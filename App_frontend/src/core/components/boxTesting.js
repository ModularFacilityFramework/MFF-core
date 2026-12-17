// For tests only: reading and moving the chips of the boxes of names (PeopleBoxes).
/* eslint-disable testing-library/no-node-access */
import { screen, fireEvent } from '@testing-library/react';

export const box = (title, scope = screen) => scope.getByRole('group', { name: title });
const chipsIn = (title, scope) => Array.from(box(title, scope).querySelectorAll('[draggable="true"]'));
// the names in a box, without the "+", the type's icon and the "×"
export const names = (title, scope) => chipsIn(title, scope).map((el) => el.textContent.replace(/^\+ /, '').replace(/^\S+ /, '').replace(/ ×$/, ''));
export const chip = (title, text, scope) => {
    const found = chipsIn(title, scope).find((el) => el.textContent.includes(text));
    if (!found) throw new Error(`No "${text}" in the box "${title}"`);
    return found;
};
export const clickChip = (title, text, scope) => fireEvent.click(chip(title, text, scope));
export const dragChip = (from, to, type, id, scope) => fireEvent.drop(box(to, scope), { dataTransfer: { getData: () => `${type}:${from}:${id}` } });
