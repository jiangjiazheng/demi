import { config } from '../../../config/index';
import {
  clearSearchHistory,
  getSearchHistory,
  getSearchPopular,
} from '../../../services/good/fetchSearchHistory';

Page({
  data: {
    historyWords: [],
    popularWords: [],
    searchValue: '',
    dialog: {
      title: '确认删除当前历史记录',
      showCancelButton: true,
      message: '',
    },
    dialogShow: false,
  },

  deleteType: 0,
  deleteIndex: '',

  onShow() {
    this.queryHistory();
    this.queryPopular();
  },

  async queryHistory() {
    try {
      const { historyWords = [] } = await getSearchHistory();
      this.setData({ historyWords });
    } catch (error) {
      console.error(error);
    }
  },

  async queryPopular() {
    try {
      const data = await getSearchPopular();
      const code = 'Success';
      if (String(code).toUpperCase() === 'SUCCESS') {
        const { popularWords = [] } = data;
        this.setData({
          popularWords,
        });
      }
    } catch (error) {
      console.error(error);
    }
  },

  async confirm() {
    const { historyWords } = this.data;
    const { deleteType, deleteIndex } = this;
    if (!config.useMock) {
      try {
        if (deleteType === 0 && historyWords[deleteIndex] === undefined) return;
        await clearSearchHistory(deleteType === 0 ? historyWords[deleteIndex] : null);
        await this.queryHistory();
        this.setData({ dialogShow: false });
      } catch (error) {
        wx.showToast({ title: error.message || '搜索历史删除失败', icon: 'none' });
      }
      return;
    }
    historyWords.splice(deleteIndex, 1);
    if (deleteType === 0) {
      this.setData({
        historyWords,
        dialogShow: false,
      });
    } else {
      this.setData({ historyWords: [], dialogShow: false });
    }
  },

  close() {
    this.setData({ dialogShow: false });
  },

  handleClearHistory() {
    const { dialog } = this.data;
    this.deleteType = 1;
    this.setData({
      dialog: {
        ...dialog,
        message: '确认删除所有历史记录',
      },
      dialogShow: true,
    });
  },

  deleteCurr(e) {
    const { index } = e.currentTarget.dataset;
    const { dialog } = this.data;
    this.deleteIndex = index;
    this.deleteType = 0;
    this.setData({
      dialog: {
        ...dialog,
        message: '确认删除当前历史记录',
      },
      dialogShow: true,
    });
  },

  handleWordTap(e) {
    this.openResults(e.currentTarget.dataset.word);
  },

  handleInput({ detail: { value } }) {
    this.setData({ searchValue: value });
  },

  handleSubmit(e) {
    this.openResults(e.detail?.value ?? this.data.searchValue);
  },

  openResults(value) {
    const keyword = String(value ?? '').trim();
    if (!keyword) return;
    wx.navigateTo({
      url: `/pages/goods/result/index?searchValue=${encodeURIComponent(keyword)}`,
    });
  },
});
