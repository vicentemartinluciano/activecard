/** @jest-environment jsdom */
import React from 'react';
import { Platform } from 'react-native';
import { act, create } from 'react-test-renderer';

import useStudyKeyboard from '../useStudyKeyboard';

jest.mock('expo-router', () => ({
  useFocusEffect: (callback) => require('react').useEffect(callback, [callback]),
}));

let screen;
let previousOS;
const flip = jest.fn();
const grade = jest.fn().mockResolvedValue(undefined);
const toggleFullscreen = jest.fn();

function StudyKeyboard() {
  useStudyKeyboard({ enabled: true, flipped: true, flip, grade, toggleFullscreen });
  return null;
}

beforeEach(async () => {
  previousOS = Platform.OS;
  Platform.OS = 'web';
  await act(async () => { screen = create(<StudyKeyboard />); });
});

afterEach(async () => {
  await act(async () => screen.unmount());
  Platform.OS = previousOS;
  document.body.innerHTML = '';
  jest.clearAllMocks();
});

test.each(['button', 'link'])('un control con role=%s no dispara además el atajo de la tarjeta', async (role) => {
  const control = document.createElement('div');
  control.setAttribute('role', role);
  const icon = document.createElement('span');
  control.append(icon);
  document.body.append(control);
  await act(async () => {
    icon.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    icon.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  });
  expect(flip).not.toHaveBeenCalled();
  expect(grade).not.toHaveBeenCalled();
});

test('Espacio y la flecha siguen funcionando sobre el área de estudio', async () => {
  const card = document.createElement('div');
  document.body.append(card);
  await act(async () => {
    card.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  });
  expect(flip).toHaveBeenCalledTimes(1);
  expect(grade).toHaveBeenCalledWith('hard');
});

test('Espacio y las flechas funcionan con el foco en la cara accesible', async () => {
  const card = document.createElement('div');
  card.setAttribute('role', 'button');
  card.setAttribute('data-study-flip', 'true');
  document.body.append(card);
  await act(async () => {
    card.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(flip).toHaveBeenCalledTimes(1);
  expect(grade).toHaveBeenCalledWith('good');
});

test('F alterna pantalla completa en estudio y respeta inputs o controles', async () => {
  const area = document.createElement('div');
  const input = document.createElement('input');
  const button = document.createElement('button');
  document.body.append(area, input, button);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', bubbles: true }));
  });
  expect(toggleFullscreen).not.toHaveBeenCalled();

  await act(async () => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', bubbles: true }));
  });
  expect(toggleFullscreen).toHaveBeenCalledTimes(2);
});
