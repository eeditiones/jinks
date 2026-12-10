/**
 * Keyboard handling shared by both trees (WAI-ARIA tree pattern).
 *
 * @param {KeyboardEvent} ev
 * @param {object[]} items visible items in display order
 * @param {number} index index of the focused item, -1 if none
 * @param {object} ops { expandable(item), expanded(item), toggle(item, open), parent(item), activate(item) }
 * @returns {number|null} index of the item to focus, or null if the key was not handled
 */
export function treeKeydown(ev, items, index, ops) {
    const item = items[index];
    let next = index;
    switch (ev.key) {
        case 'ArrowDown': next = Math.min(items.length - 1, index + 1); break;
        case 'ArrowUp': next = Math.max(0, index - 1); break;
        case 'Home': next = 0; break;
        case 'End': next = items.length - 1; break;
        case 'ArrowRight':
            if (item && ops.expandable(item)) {
                if (!ops.expanded(item)) ops.toggle(item, true);
                else if (items[index + 1] && ops.parent(items[index + 1]) === item) next = index + 1;
            }
            break;
        case 'ArrowLeft':
            if (item && ops.expandable(item) && ops.expanded(item)) ops.toggle(item, false);
            else if (item && ops.parent(item)) next = Math.max(0, items.indexOf(ops.parent(item)));
            break;
        case 'Enter':
        case ' ':
            if (item) ops.activate(item);
            break;
        default:
            return null;
    }
    ev.preventDefault();
    return Math.max(0, next);
}
