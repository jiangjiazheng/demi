import { request } from '../_utils/request';
import { config } from '../../config/index';
import { dataSource } from '../../config/data-source';

const historyKey = 'wholesale.searchHistory';
const useLocalHistory = () => !config.useMock && dataSource.mode === 'cloud';
let initializeHistory;

async function readLocalHistory() {
  const stored = wx.getStorageSync(historyKey);
  if (Array.isArray(stored)) return;
  if (!initializeHistory) {
    initializeHistory = (async () => {
      let words = [];
      try {
        const { historyWords } = await request('getSearchHistory');
        if (Array.isArray(historyWords)) {
          words = [...new Set(historyWords.filter((word) => typeof word === 'string' && word.trim()))].slice(0, 20);
        }
      } catch {
        // Existing cloud history may not be available for this user.
      }
      wx.setStorageSync(historyKey, words);
    })().finally(() => { initializeHistory = undefined; });
  }
  return initializeHistory;
}

export async function recordSearchHistory(value) {
  if (!useLocalHistory()) return;
  const word = value.trim().slice(0, 80);
  if (!word) return;
  await readLocalHistory();
  const words = wx.getStorageSync(historyKey);
  if (words[0] !== word) {
    wx.setStorageSync(historyKey, [word, ...words.filter((item) => item !== word)].slice(0, 20));
  }
}

export async function clearSearchHistory(word) {
  if (!useLocalHistory()) return request('clearSearchHistory', word);
  await readLocalHistory();
  const words = wx.getStorageSync(historyKey);
  wx.setStorageSync(historyKey, word == null ? [] : words.filter((item) => item !== word));
}

/** 获取搜索历史 */
function mockSearchHistory() {
  const { delay } = require('../_utils/delay');
  const { getSearchHistory } = require('../../model/search');
  return delay().then(() => getSearchHistory());
}

/** 获取搜索历史 */
export function getSearchHistory() {
  if (config.useMock) {
    return mockSearchHistory();
  }
  if (useLocalHistory()) return readLocalHistory().then(() => ({ historyWords: wx.getStorageSync(historyKey) }));
  return request('getSearchHistory');
}

/** 获取搜索历史 */
function mockSearchPopular() {
  const { delay } = require('../_utils/delay');
  const { getSearchPopular } = require('../../model/search');
  return delay().then(() => getSearchPopular());
}

/** 获取搜索历史 */
export function getSearchPopular() {
  if (config.useMock) {
    return mockSearchPopular();
  }
  return request('getSearchPopular');
}
