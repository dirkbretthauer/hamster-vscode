/**
 * The simulator's runtime adapter: hamster objects and commands (`vor`,
 * `nimm`, …) on the simulator engine, the `Territorium`/`Territory` queries,
 * and terminal input. Every other class goes to the Java library in
 * `lang/hamster-java-library.ts`.
 */
import { isWallAt, insideTerrain, findHamster, type Terrain } from '../shared/terrainEngineState.ts';
import { hamsterError, type LoggedResult, type SimulatorEngine, type SimulatorState } from './engine.ts';
import type { RuntimeAdapter } from '../../../lang/hamster-state.ts';
import { canonicalHamsterCommandName, HAMSTER_CONSTANTS } from '../../../lang/hamster-api.ts';
import { libraryException } from '../../../lang/hamster-exceptions.ts';
import { JAVA_LIBRARY_NOT_HANDLED, createJavaLibrary } from '../../../lang/hamster-java-library.ts';

/**
 * A library object this adapter builds for the runner (collections, timers,
 * locks, `Random`, …). Each class reads different fields, so they stay loosely
 * typed, as in `lang/hamster-concurrency.ts`.
 */
type LibraryObject = Record<string, any>;

/** A `Hamster` value; `id` is null until `init` places it on the territory. */
interface HamsterRef {
    __kind: 'hamster';
    id: number | null;
    className: string;
}


/** Commands whose first argument is their text or prompt rather than a hamster. */
const TEXT_COMMANDS = new Set(['schreib', 'liesZahl', 'liesZeichenkette']);

/** Sentinel returned by `callHamsterCommand` when the name isn't a hamster command. */
const HAMSTER_METHOD_NOT_HANDLED = Symbol('hamsterMethodNotHandled');

/** `Territorium` query → the name its instruction log line uses (`hamster.*` labels in the reference). */
const TERRITORY_LOG_NAMES: Record<string, string> = {
    getAnzahlReihen: 'getAnzahlReihen', getNumberOfRows: 'getAnzahlReihen',
    getAnzahlSpalten: 'getAnzahlSpalten', getNumberOfColumns: 'getAnzahlSpalten',
    mauerDa: 'Mauer', wall: 'Mauer',
    getAnzahlKoerner: 'getAnzahlKoerner', getNumberOfGrains: 'getAnzahlKoerner',
    getAnzahlHamster: 'getAnzahlHamster', getNumberOfHamsters: 'getAnzahlHamster',
    getHamster: 'getHamster',
};

const UNINITIALIZED_HAMSTER_TEXT = 'Hamster has not been initialized yet';
const DIRECTION_NAMES = ['NORTH', 'EAST', 'SOUTH', 'WEST'];

function describeHamster(terrain: Terrain, id: number) {
    const hamster = findHamster(terrain, id);
    if (!hamster) return UNINITIALIZED_HAMSTER_TEXT;
    return 'Hamster on tile (' + hamster.y + '/' + hamster.x + ') looking in direction ' +
        DIRECTION_NAMES[hamster.dir] + ' with ' + hamster.mouth + ' corn in its mouth';
}

function defaultHamsterId(args: unknown[]) {
    if (!args || args.length === 0) return -1;
    const first = args[0];
    if (first && typeof first === 'object' && (first as HamsterRef).__kind === 'hamster') return Number((first as HamsterRef).id);
    return Number(first);
}


interface HamsterRuntimeDeps {
    /** The simulator engine's built-in API (vor/nimm/...). */
    engine: SimulatorEngine;
    /** Live (non-cloned) engine state; the runtime only runs once the engine has one. */
    getEngineState: () => SimulatorState | null;
    /** Writes `System.out`/`System.err` output to the on-screen log (hamster commands log through the engine). */
    appendLog: (text: string, isError?: boolean) => void;
    readTerminalValue: (kind: 'number' | 'string', hamsterId: number, prompt: unknown) => number | string;
    /** The simulation clock; wall-clock time when omitted. */
    currentTimeMillis?: () => number;
}

export function createHamsterRuntime(
    { engine, getEngineState, appendLog, readTerminalValue, currentTimeMillis }: HamsterRuntimeDeps,
) {
    const library = createJavaLibrary({
        // `System.out`/`System.err` print to the log, and `Scanner(System.in)` reads from the terminal.
        io: {
            print: (text: string, isError: boolean) => appendLog(text, isError),
            read: (kind: 'number' | 'string') => readTerminalValue(kind, -1, ''),
        },
        currentTimeMillis,
    });
    /** "row,col" → the tile's lock object (see `tileLock`). */
    const tileLocks = new Map<string, LibraryObject>();

    /** Hamster handle whose toString makes string concatenation print the description, as in Java. */
    function createHamsterRef(id: number | null, className: string) {
        const ref: HamsterRef = { __kind: 'hamster', id, className };
        Object.defineProperty(ref, 'toString', {
            value: () => (ref.id === null ? UNINITIALIZED_HAMSTER_TEXT : describeHamster(getEngineState()!.terrain, ref.id)),
            enumerable: false,
        });
        return ref;
    }

    /**
     * Records which hamster a failed command ran on, for `HamsterException.getHamster()`.
     * An explicit receiver keeps its identity; implicit calls only know the engine's id.
     */
    function withFailingHamster<T>(receiver: LibraryObject | null, action: () => T): T {
        try {
            return action();
        } catch (error) {
            const failure = error as Error | null | undefined;
            if (failure?.hamsterExceptionType && !failure.hamsterRef) {
                if (receiver) failure.hamsterRef = receiver;
                else if (failure.hamsterId !== undefined) failure.hamsterRef = createHamsterRef(failure.hamsterId, 'Hamster');
            }
            throw error;
        }
    }

    /** `liesZahl`/`liesZeichenkette`, logged with the value once it was typed (Scanner reads are not logged). */
    function readAndLog(kind: 'number' | 'string', hamsterId: number, prompt: unknown) {
        const value = readTerminalValue(kind, hamsterId, prompt);
        const call = (kind === 'number' ? 'liesZahl' : 'liesZeichenkette') + '("' + (prompt === undefined ? '' : String(prompt)) + '")';
        engine.logInstruction(hamsterId, call, value);
        return value;
    }

    function territoryHamsters(args: unknown[]) {
        let hamsters = getEngineState()!.terrain.hamsters;
        if (args.length >= 2) {
            const row = Number(args[0]), col = Number(args[1]);
            hamsters = hamsters.filter(h => h.y === row && h.x === col);
        }
        // The reference (compiled-program path) lists the standard hamster last.
        hamsters = [...hamsters.filter(h => h.id !== -1), ...hamsters.filter(h => h.id === -1)];
        return hamsters.map(h => createHamsterRef(h.id, 'Hamster'));
    }

    /**
     * `Territorium.getKachel(row, col)`: one plain object per tile, the same on
     * every call, so programs can `synchronized` on a tile. Like the
     * reference's tile array, a position outside the territory throws.
     */
    function tileLock(terrain: Terrain, row: number, col: number) {
        if (!Number.isInteger(row) || !Number.isInteger(col) || !insideTerrain(terrain, col, row)) {
            throw libraryException('ArrayIndexOutOfBoundsException',
                'Tile (' + row + ', ' + col + ') is outside the territory');
        }
        const key = row + ',' + col;
        if (!tileLocks.has(key)) tileLocks.set(key, { __kind: 'object', className: 'Object', fields: Object.create(null) });
        return tileLocks.get(key);
    }

    /**
     * `Territorium` queries and their instruction log line, which the
     * reference writes for every query except `getKachel` (`Mauer` is its
     * log label for `mauerDa`). A call with a row and column names them.
     */
    function callTerritoryBuiltin(methodName: string, args: unknown[]) {
        const result = queryTerritory(methodName, args);
        const logName = TERRITORY_LOG_NAMES[methodName];
        if (logName) {
            const cell = args.length >= 2 ? Number(args[0]) + ', ' + Number(args[1]) : '';
            const logged = Array.isArray(result) ? '[' + result.map(h => h.id).join(', ') + ']' : result;
            // Every logged query answers a number, a boolean or a list of hamsters.
            engine.logInstruction(null, logName + '(' + cell + ')', logged as LoggedResult);
        }
        return result;
    }

    function queryTerritory(methodName: string, args: unknown[]) {
        const terrain = getEngineState()!.terrain;
        switch (methodName) {
            case 'getKachel':
            case 'getTile': return tileLock(terrain, Number(args[0]), Number(args[1]));
            case 'getAnzahlReihen':
            case 'getNumberOfRows': return terrain.height;
            case 'getAnzahlSpalten':
            case 'getNumberOfColumns': return terrain.width;
            case 'mauerDa':
            case 'wall': return isWallAt(terrain, Number(args[1]), Number(args[0]));
            case 'getAnzahlKoerner':
            case 'getNumberOfGrains':
                if (args.length >= 2) {
                    const row = Number(args[0]), col = Number(args[1]);
                    return insideTerrain(terrain, col, row) ? terrain.corn[row][col] : 0;
                }
                return terrain.corn.reduce(
                    (total, row) => total + row.reduce((sum, count) => sum + count, 0), 0
                );
            case 'getAnzahlHamster':
            case 'getNumberOfHamsters': return territoryHamsters(args).length;
            case 'getHamster': return territoryHamsters(args);
            default: throw new Error('Unknown territory function: ' + methodName);
        }
    }

    /** Runs a hamster command for hamster `hid` (-1 is the default hamster). */
    function callHamsterCommand(hid: number, commandName: string, args: unknown[]) {
        switch (commandName) {
            case 'vor': return engine.vor(hid);
            case 'linksUm': return engine.linksUm(hid);
            case 'rechtsUm': engine.linksUm(hid); engine.linksUm(hid); return engine.linksUm(hid);
            case 'nimm': return engine.nimm(hid);
            case 'gib': return engine.gib(hid);
            case 'vornFrei': return engine.vornFrei(hid);
            case 'kornDa': return engine.kornDa(hid);
            case 'maulLeer': return engine.maulLeer(hid);
            case 'getReihe': return engine.getReihe(hid);
            case 'getSpalte': return engine.getSpalte(hid);
            case 'getBlickrichtung': return engine.getBlickrichtung(hid);
            case 'getAnzahlKoerner': return engine.getAnzahlKoerner(hid);
            case 'getFarbe': return engine.getColor(hid);
            case 'schreib': engine.schreib(hid, String(args.length > 0 ? args[0] : '')); return undefined;
            case 'liesZahl': return readAndLog('number', hid, args[0]);
            case 'liesZeichenkette': return readAndLog('string', hid, args[0]);
            default: return HAMSTER_METHOD_NOT_HANDLED;
        }
    }

    function callBuiltin(name: string, args: unknown[]): unknown {
        return withFailingHamster(null, () => callBuiltinUnguarded(name, args));
    }

    function callBuiltinUnguarded(name: string, args: unknown[]): unknown {
        const separator = name.lastIndexOf('.');
        const receiverName = separator >= 0 ? name.slice(0, separator) : '';
        const rawMethodName = separator >= 0 ? name.slice(separator + 1) : name;
        // `Thread.*` statics never reach here: the runner intercepts them,
        // because they must be able to block and this adapter is synchronous.
        if (receiverName === 'Territorium' || receiverName === 'Territory') {
            return callTerritoryBuiltin(rawMethodName, args);
        }
        const libraryResult = library.callStatic(receiverName, rawMethodName, args);
        if (libraryResult !== JAVA_LIBRARY_NOT_HANDLED) return libraryResult;
        if ((receiverName === 'Hamster' || receiverName.endsWith('Hamster')) &&
            (rawMethodName === 'getStandardHamster' ||
             rawMethodName === 'getStandardHamsterAlsDrehHamster' ||
             rawMethodName === 'getDefaultHamster')) {
            return createHamsterRef(-1, 'Hamster');
        }
        if ((receiverName === 'Hamster' || receiverName.endsWith('Hamster')) &&
            (rawMethodName === 'getAnzahlHamster' || rawMethodName === 'getNumberOfHamsters')) {
            return callTerritoryBuiltin('getAnzahlHamster', []);
        }
        const isHamsterReceiver = receiverName === 'Hamster' || receiverName.endsWith('Hamster');
        const methodName = !receiverName || isHamsterReceiver
            ? canonicalHamsterCommandName(rawMethodName)
            : rawMethodName;
        if (methodName === 'createHamster') {
            if (args.length < 4) throw new Error('createHamster expects at least 4 arguments');
            return engine.createHamster(
                Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]),
                args.length >= 5 ? Number(args[4]) : undefined,
            );
        }
        const hid = TEXT_COMMANDS.has(methodName) ? -1 : defaultHamsterId(args);
        const result = callHamsterCommand(hid, methodName, args);
        if (result !== HAMSTER_METHOD_NOT_HANDLED) return result;
        throw new Error('Unknown function: ' + name);
    }

    return {
        setClock: library.setClock,
        resolveIdentifier: library.resolveIdentifier,
        createObject(className: string, args: unknown[]) {
            if (!className.endsWith('Hamster')) return library.createObject(className, args);
            if (args.length === 0) {
                return createHamsterRef(null, className);
            }
            const template = args[0] as HamsterRef | null | undefined;
            if (args.length === 1 && template?.__kind === 'hamster') {
                if (template.id === null) return createHamsterRef(null, className);
                const source = findHamster(getEngineState()!.terrain, template.id);
                if (!source) {
                    throw hamsterError('HamsterNotInitializedException', 'Hamster not initialised');
                }
                const id = engine.createHamster(source.y, source.x, source.dir, source.mouth, source.color);
                return createHamsterRef(id, className);
            }
            if (args.length < 4) throw new Error(className + ' constructor expects at least 4 arguments');
            const id = engine.createHamster(
                Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]),
                args.length >= 5 ? Number(args[4]) : undefined,
            );
            return createHamsterRef(id, className);
        },
        // The runner hands these any Java value; each branch checks `__kind` or `typeof` before reading it.
        getMember(receiver: any, property: string) {
            if (receiver && receiver.__kind === 'class' && receiver.name === 'Hamster' &&
                Object.hasOwn(HAMSTER_CONSTANTS, property)) {
                return HAMSTER_CONSTANTS[property];
            }
            return library.getMember(receiver, property);
        },
        setMember: library.setMember,
        callMethod(receiver: any, methodName: string, args: unknown[]): unknown {
            if (receiver && receiver.__kind === 'hamster') {
                const commandName = canonicalHamsterCommandName(methodName);
                if (commandName === 'init') {
                    // The reference ignores a repeated init().
                    if (receiver.id !== null) return undefined;
                    if (args.length < 4) throw new Error(methodName + ' expects at least 4 arguments');
                    receiver.id = engine.createHamster(
                        Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]),
                        args.length >= 5 ? Number(args[4]) : undefined,
                    );
                    return undefined;
                }
                // Like the reference, toString() describes an uninitialized hamster instead of throwing.
                if (receiver.id === null && commandName === 'toString') return UNINITIALIZED_HAMSTER_TEXT;
                if (receiver.id === null) throw hamsterError('HamsterNotInitializedException', receiver.className + ' is not initialized');
                const hid = receiver.id;
                if (commandName === 'toString') return describeHamster(getEngineState()!.terrain, hid);
                // Not a hamster command: the generic handling below ends in "Unsupported method call".
                const result = withFailingHamster(receiver, () => callHamsterCommand(hid, commandName, args));
                if (result !== HAMSTER_METHOD_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'class') return callBuiltin(receiver.name + '.' + methodName, args);
            return library.callMethod(receiver, methodName, args);
        },
        callBuiltin,
    } satisfies RuntimeAdapter;
}
