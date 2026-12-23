// The shared drag and drop (coreApi.ui.DragItem and DropZone).
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { DragItem, DropZone } from './DragDrop';

const dt = () => ({ data: {}, setData(k, v) { this.data[k] = v; }, getData(k) { return this.data[k]; }, effectAllowed: '', dropEffect: '' });

test('dropping an accepted item calls onDrop once with its type, id and data', () => {
    const onDrop = jest.fn();
    render(<><DragItem type="puck" id={7} data={{ from: 3 }} label="Puck 7">P</DragItem><DropZone accept="puck" label="Slot 4" onDrop={onDrop}>S</DropZone></>);
    const t = dt();
    fireEvent.dragStart(screen.getByLabelText('Puck 7'), { dataTransfer: t });
    expect(screen.getByLabelText('Puck 7').getAttribute('data-dragging')).toBe('true');
    fireEvent.dragOver(screen.getByLabelText('Slot 4'), { dataTransfer: t });
    expect(screen.getByLabelText('Slot 4').getAttribute('data-over')).toBe('true');
    fireEvent.drop(screen.getByLabelText('Slot 4'), { dataTransfer: t });
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith({ type: 'puck', id: 7, data: { from: 3 } });
    expect(screen.queryByLabelText('Slot 4').getAttribute('data-over')).toBeNull();
});

test('a zone does not take another type, and a disabled zone or item does nothing', () => {
    const onDrop = jest.fn();
    render(<><DragItem type="grid" id={1} label="Grid">G</DragItem><DragItem type="puck" id={2} label="Off" disabled>O</DragItem>
        <DropZone accept={['puck']} label="Slot" onDrop={onDrop}>S</DropZone><DropZone label="Off zone" disabled onDrop={onDrop}>Z</DropZone></>);
    const t = dt();
    fireEvent.dragStart(screen.getByLabelText('Grid'), { dataTransfer: t });
    fireEvent.dragOver(screen.getByLabelText('Slot'), { dataTransfer: t });
    expect(screen.queryByLabelText('Slot').getAttribute('data-over')).toBeNull();
    fireEvent.drop(screen.getByLabelText('Slot'), { dataTransfer: t });
    fireEvent.drop(screen.getByLabelText('Off zone'), { dataTransfer: t });
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Off').getAttribute('draggable')).toBe('false');
});
