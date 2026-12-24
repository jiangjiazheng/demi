import { config } from '../../../config/index';
import { request } from '../../../services/_utils/request';

Page({
  data: {
    nameValue: '',
  },
  onLoad(options) {
    let name = options?.name || '';
    try {
      name = decodeURIComponent(name);
    } catch {
      name = String(options?.name || '');
    }
    this.setData({
      nameValue: name,
    });
  },
  async onSubmit() {
    if (this.saving) return;
    this.saving = true;
    try {
      if (!config.useMock) await request('updateProfile', { nickName: this.data.nameValue });
      wx.navigateBack();
    } catch (error) {
      wx.showToast({ title: error.message || '昵称保存失败', icon: 'none' });
    } finally {
      this.saving = false;
    }
  },
  clearContent() {
    this.setData({
      nameValue: '',
    });
  },
});
