/**
 * The built-in Hamster API: the commands a program calls bare (`vor()`) or on
 * a hamster (`paul.vor()`), and the constants of the `Hamster` class. The
 * runner, the diagnostics and the simulator's runtime adapter all read the
 * command names from here.
 */

interface HamsterCommand {
    /** The German name, which the runtime adapter dispatches on. */
    readonly name: string;
    /** Other names for the same command, such as those of the English API. */
    readonly aliases?: readonly string[];
    /** The debugger stops before it runs; static queries of the `Hamster` class do not stop. */
    readonly isStep: boolean;
    /**
     * Programs commonly define a function of this name themselves, so the
     * program's function wins even when the call's argument count does not
     * match it: the mismatch is reported instead of running the built-in.
     */
    readonly isOftenProgramDefined?: boolean;
}

const HAMSTER_COMMANDS: readonly HamsterCommand[] = [
    { name: 'vor', aliases: ['move'], isStep: true },
    { name: 'linksUm', aliases: ['turnLeft'], isStep: true },
    { name: 'rechtsUm', isStep: true, isOftenProgramDefined: true },
    { name: 'nimm', aliases: ['pickGrain'], isStep: true },
    { name: 'gib', aliases: ['putGrain'], isStep: true },
    { name: 'vornFrei', aliases: ['frontIsClear'], isStep: true },
    { name: 'kornDa', aliases: ['grainAvailable'], isStep: true },
    { name: 'maulLeer', aliases: ['mouthEmpty'], isStep: true },
    { name: 'getReihe', aliases: ['getRow'], isStep: true },
    { name: 'getSpalte', aliases: ['getColumn'], isStep: true },
    { name: 'getBlickrichtung', aliases: ['getDirection'], isStep: true },
    { name: 'getAnzahlKoerner', aliases: ['anzahlKoerner', 'getNumberOfGrains'], isStep: true },
    { name: 'getFarbe', aliases: ['getColor'], isStep: false },
    { name: 'schreib', aliases: ['write'], isStep: true },
    { name: 'liesZahl', aliases: ['readNumber', 'readInt'], isStep: true },
    { name: 'liesZeichenkette', aliases: ['readString', 'liesString'], isStep: true },
    { name: 'createHamster', isStep: true },
    { name: 'init', aliases: ['initialisiere'], isStep: true },
    { name: 'getStandardHamster', aliases: ['getDefaultHamster'], isStep: false },
    { name: 'getAnzahlHamster', aliases: ['getNumberOfHamsters'], isStep: false },
];

function namesOf(commands: readonly HamsterCommand[]): Set<string> {
    return new Set(commands.flatMap(command => [command.name, ...(command.aliases ?? [])]));
}

/** Every name of every command, aliases included. */
export const HAMSTER_COMMAND_NAMES = namesOf(HAMSTER_COMMANDS);

/** Names the debugger stops before. */
export const HAMSTER_STEP_NAMES = namesOf(HAMSTER_COMMANDS.filter(command => command.isStep));

/** Step names a program's own function of the same name does not hide when its argument count differs. */
export const HAMSTER_BUILTIN_STEP_NAMES = namesOf(
    HAMSTER_COMMANDS.filter(command => command.isStep && !command.isOftenProgramDefined));

const CANONICAL_NAMES = new Map(HAMSTER_COMMANDS.flatMap(command =>
    (command.aliases ?? []).map(alias => [alias, command.name] as const)));

/** The German name of a command called by one of its aliases; any other name unchanged. */
export function canonicalHamsterCommandName(name: string): string {
    return CANONICAL_NAMES.get(name) ?? name;
}

/** `Hamster.NORD`, `Hamster.BLAU`, …: the directions and colours, in German and English. */
export const HAMSTER_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
    NORD: 0, NORTH: 0, OST: 1, EAST: 1, SUED: 2, SOUTH: 2, WEST: 3,
    BLAU: 0, BLUE: 0, ROT: 1, RED: 1, GRUEN: 2, GREEN: 2,
    GELB: 3, YELLOW: 3, CYAN: 4, MAGENTA: 5, ORANGE: 6, PINK: 7,
    GRAU: 8, GRAY: 8, WEISS: 9, WHITE: 9,
});
