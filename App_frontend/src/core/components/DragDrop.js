import React, { useState } from 'react';

// THE drag and drop of items (coreApi.ui.DragItem and coreApi.ui.DropZone): drag a thing from one place and drop it on another, as
// the chips of the Access page do. A module never writes its own onDragStart / onDrop for this.
//
//   <coreApi.ui.DragItem type="puck" id={7} data={{ from: 'slot-3' }} label="Puck 12">  ...anything, e.g. a PuckDiagram...  </coreApi.ui.DragItem>
//   <coreApi.ui.DropZone accept="puck" label="Slot 4" onDrop={({ type, id, data }) => save(id, 4)}> ...the slot... </coreApi.ui.DropZone>
//
// DragItem   type    what kind of thing it is (a string)           id    which one                data   anything that can be written as JSON
//            label   its accessible name (and the tooltip)         disabled   cannot be dragged
//            style / className: for the wrapper (a div, display: inline-block)
// DropZone   accept  a type or a list of types it takes (not given: any)
//            onDrop({ type, id, data }): called once when an item it accepts is dropped on it. Nothing is shown "are you sure": the module saves at once.
//            label   its accessible name         disabled   takes nothing
//            style / className: for the wrapper (a div); while an accepted item is over it, it gets a solid outline in the accent colour and data-over="true"
// While an item is dragged, its DragItem gets data-dragging="true" and half opacity. Dragging is mouse and touch-pen only; a module keeps a
// click or a menu for people who cannot drag.

let current = null;                       // the item being dragged (the browser hides the data until the drop, so the zone checks accept from here)

const accepts = (accept, type) => accept == null || (Array.isArray(accept) ? accept : [accept]).includes(type);

// The same mechanism for a thing that is not a div (a well of PuckDiagram, a part of a drawing): the drag item is set with beginDrag(item, event) on
// dragstart and cleared with endDrag() on dragend; a target asks dragTakes(accept) on dragover and takeDragged() on drop (the item, or null).
export const beginDrag = (item, e) => {
    current = { type: item.type, id: item.id, data: item.data };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', JSON.stringify({ type: item.type, id: item.id }));
};
export const endDrag = () => { current = null; };
export const dragTakes = (accept) => !!current && accepts(accept, current.type);
export const takeDragged = () => { const item = current; current = null; return item; };

export function DragItem({ type, id, data, label, disabled = false, children, style, className }) {
    const [dragging, setDragging] = useState(false);
    return (
        <div
            draggable={!disabled}
            aria-label={label} title={label}
            data-dragging={dragging ? 'true' : undefined}
            className={className}
            onDragStart={(e) => {
                current = { type, id, data };
                setDragging(true);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', JSON.stringify({ type, id }));
            }}
            onDragEnd={() => { current = null; setDragging(false); }}
            style={{ display: 'inline-block', cursor: disabled ? 'default' : 'grab', opacity: dragging ? 0.5 : 1, ...style }}
        >
            {children}
        </div>
    );
}

export function DropZone({ accept, onDrop, label, disabled = false, children, style, className }) {
    const [over, setOver] = useState(false);
    const takes = () => !disabled && current && accepts(accept, current.type);
    return (
        <div
            role="group" aria-label={label}
            data-over={over ? 'true' : undefined}
            className={className}
            onDragOver={(e) => { if (takes()) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(true); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
            onDrop={(e) => {
                setOver(false);
                if (!takes()) return;
                e.preventDefault();
                const item = current;
                current = null;
                if (onDrop) onDrop(item);
            }}
            style={{ outline: over ? '2px solid var(--accent)' : '2px solid transparent', outlineOffset: '-2px', background: over ? 'var(--ok-soft)' : undefined, ...style }}
        >
            {children}
        </div>
    );
}
