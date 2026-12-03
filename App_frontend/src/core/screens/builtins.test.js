/* eslint-disable testing-library/no-node-access, testing-library/no-container */
import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { ImageView, Plot, MarkedProgressBar } from './builtins';

describe('built-in widgets', () => {
  test('ImageView draws the picture the binding names', () => {
    const setValue = jest.fn(); const emit = jest.fn();
    const image = jest.fn(() => '/files/x.png');
    const { container } = render(<ImageView props={{ image: { root: 'r', path: 'x.png' }, marks: [{ x: 0.5, y: 0.5, label: '1' }] }} setValue={setValue} emit={emit} image={image} />);
    expect(image).toHaveBeenCalledWith({ root: 'r', path: 'x.png' }, { max: undefined });
    expect(container.querySelector('img')).toHaveAttribute('src', '/files/x.png');
  });

  test('ImageView without a picture says so, and a failed picture says so', () => {
    const { rerender, container } = render(<ImageView props={{}} setValue={() => {}} emit={() => {}} image={() => ''} />);
    expect(screen.getByText('No picture')).toBeInTheDocument();
    rerender(<ImageView props={{ image: '/x.png' }} setValue={() => {}} emit={() => {}} image={() => ''} />);
    fireEvent.error(container.querySelector('img'));
    expect(screen.getByText('The picture could not be loaded')).toBeInTheDocument();
  });

  test('Plot draws series from the nucleo plot format; without data it says so', () => {
    const { container, rerender } = render(<Plot props={{ plot: { format: 1, series: [{ name: 's', kind: 'line', x: [1, 2, 3], y: [1, 4, 9] }] } }} />);
    expect(container.querySelector('svg')).not.toBeNull();
    rerender(<Plot props={{}} />);
    expect(screen.getByText('No data')).toBeInTheDocument();
  });

  test('MarkedProgressBar clamps its value between 0 and 1 and shows its marker and text', () => {
    render(<MarkedProgressBar props={{ value: 1.7, marker: 0.5, text: '40 %' }} />);
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '1');
    expect(screen.getByTestId('marker')).toBeInTheDocument();
    expect(screen.getByText('40 %')).toBeInTheDocument();
  });
});
