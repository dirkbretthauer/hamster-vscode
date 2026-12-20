/**
 * The simulator toolbar's terrain picker: a `<select>` with the program's terrain and the
 * workspace's `.ter` files, which the host lists in `terrainList` messages. It shows which
 * terrain is loaded, and reports the user's choice through `onSelect` (null for the program's).
 */
import type { TerrainListItem, TerrainSource } from '../../webviewProtocol.ts';

const PINNED_TOOLTIP = 'Pinned: stays loaded when you switch programs. ' +
    'Choose "From program" to load the program\'s terrain again.';

/** Option values the host's ids (URIs) cannot take. */
const PROGRAM_VALUE = '';
const NEW_TERRITORY_VALUE = '\u0000new';
const PINNED_FALLBACK_VALUE = '\u0000pinned';

export function createTerrainPicker(select: HTMLSelectElement, onSelect: (id: string | null) => void) {
    let items: TerrainListItem[] = [];
    /** The pinned terrain's id from the host's last list, null while the program's terrain applies. */
    let pinnedId: string | null = null;
    /** Shown until the list with the pinned terrain's id arrives. */
    let pinnedName: string | null = null;
    /** What the program's terrain is, e.g. `maze.ter`; unknown while another terrain is pinned. */
    let programTerrainName: string | null = null;
    let isNewTerritory = false;
    /** Marks the shown terrain as changed in the simulator and not saved. */
    let isEdited = false;
    /** The shown terrain's file changed, and the simulator reloads it once the program stops. */
    let isReloadPending = false;

    select.addEventListener('change', () => {
        if (select.value === PROGRAM_VALUE) onSelect(null);
        else if (items.some(item => item.id === select.value)) onSelect(select.value);
    });

    function addOption(parent: HTMLElement, value: string, text: string, disabled = false) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = text;
        option.disabled = disabled;
        parent.appendChild(option);
    }

    function addGroup(label: string, groupItems: TerrainListItem[]) {
        if (groupItems.length === 0) return;
        const group = document.createElement('optgroup');
        group.label = label;
        for (const item of groupItems) {
            addOption(group, item.id, (item.id === pinnedId ? '\u{1F4CC} ' : '') + item.label);
        }
        select.appendChild(group);
    }

    function selectedValue() {
        if (isNewTerritory) return NEW_TERRITORY_VALUE;
        if (pinnedId !== null && items.some(item => item.id === pinnedId)) return pinnedId;
        if (pinnedName !== null) return PINNED_FALLBACK_VALUE;
        return PROGRAM_VALUE;
    }

    function render() {
        select.replaceChildren();
        addOption(select, PROGRAM_VALUE, programTerrainName ? 'From program: ' + programTerrainName : 'From program');
        if (isNewTerritory) addOption(select, NEW_TERRITORY_VALUE, 'New territory (not saved)', true);
        if (pinnedName !== null && !items.some(item => item.id === pinnedId)) {
            addOption(select, PINNED_FALLBACK_VALUE, '\u{1F4CC} ' + pinnedName, true);
        }
        addGroup('Next to the program', items.filter(item => item.isNextToProgram));
        addGroup('Workspace', items.filter(item => !item.isNextToProgram));
        const value = selectedValue();
        select.value = value;
        const selected = select.selectedOptions[0];
        if (selected && isEdited && !isNewTerritory) selected.textContent += ' \u25CF';
        if (selected && isReloadPending) selected.textContent += ' \u21BB';
        select.title = value === PROGRAM_VALUE ? 'The terrain that belongs to the program'
            : value === NEW_TERRITORY_VALUE ? 'Not saved to a file' : PINNED_TOOLTIP;
        if (isReloadPending) select.title = 'The file changed; the simulator reloads it when the program stops';
    }

    return {
        /** A terrain was loaded from `source`, or with null the program has no terrain file. */
        showLoaded(source: TerrainSource | null) {
            isNewTerritory = false;
            if (source?.pinned) {
                pinnedName = source.name;
                programTerrainName = null;
            } else {
                pinnedName = null;
                pinnedId = null;
                programTerrainName = source ? source.name : 'default territory';
            }
            render();
        },
        setEdited(edited: boolean) {
            isEdited = edited;
            render();
        },
        setReloadPending(pending: boolean) {
            if (pending === isReloadPending) return;
            isReloadPending = pending;
            render();
        },
        showNewTerritory() {
            isNewTerritory = true;
            render();
        },
        setList(listItems: TerrainListItem[], selectedId: string | null) {
            items = listItems;
            pinnedId = selectedId;
            if (selectedId === null) pinnedName = null;
            render();
        },
    };
}
