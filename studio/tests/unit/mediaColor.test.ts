import { describe, expect, it } from 'vitest';
import {
  isDarkColor,
  normalizeHexColor,
  parseHexColor,
  rgbToHex,
} from '../../src/media/color';

describe('media colour helpers', () => {
  it('parses 6-digit hex colours', () => {
    expect(parseHexColor('#d7ff63')).toEqual([215, 255, 99]);
    expect(parseHexColor('000000')).toEqual([0, 0, 0]);
  });

  it('expands 3-digit hex colours', () => {
    expect(parseHexColor('#abc')).toEqual([170, 187, 204]);
  });

  it('falls back to black for malformed colours', () => {
    expect(parseHexColor('red')).toEqual([0, 0, 0]);
    expect(parseHexColor('#gggggg')).toEqual([0, 0, 0]);
    expect(parseHexColor('')).toEqual([0, 0, 0]);
  });

  it('normalizes colours to lowercase hex', () => {
    expect(normalizeHexColor('#D7FF63')).toBe('#d7ff63');
    expect(normalizeHexColor('#abc')).toBe('#aabbcc');
    expect(normalizeHexColor('not-a-colour')).toBe('#000000');
    expect(normalizeHexColor('not-a-colour', '#ffffff')).toBe('#ffffff');
  });

  it('formats rgb values back to hex', () => {
    expect(rgbToHex([215, 255, 99])).toBe('#d7ff63');
    expect(rgbToHex([300, -5, 15.6])).toBe('#ff0010');
  });

  it('detects dark colours', () => {
    expect(isDarkColor('#000000')).toBe(true);
    expect(isDarkColor('#111214')).toBe(true);
    expect(isDarkColor('#f2f2ee')).toBe(false);
    expect(isDarkColor('#d7ff63')).toBe(false);
  });
});
