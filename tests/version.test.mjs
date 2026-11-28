import test from 'node:test';
import assert from 'node:assert/strict';
import {isProductVersion} from '../product.mjs';

test('主版本允许多位，次版本和补丁版本各为一位数字', () => {
  for (const value of ['0.9.2', '1.9.9', '10.0.0', '123.4.5']) assert.equal(isProductVersion(value), true, value);
  for (const value of ['0.10.0', '0.9.10', '10.10.10', '01.0.0', '1.00.0', '1.0.0-rc', '1.0.0\n'])
    assert.equal(isProductVersion(value), false, value);
});
