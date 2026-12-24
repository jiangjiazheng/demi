import { config } from '../../../config/index';
import { dataSource } from '../../../config/data-source';
import { request } from '../../../services/_utils/request';
import { fetchPerson } from '../../../services/usercenter/fetchPerson';
import { phoneEncryption } from '../../../utils/util';
import Toast from 'tdesign-miniprogram/toast/index';

Page({
  data: {
    useMock: config.useMock,
    personInfo: {
      avatarUrl: '',
      nickName: '',
      gender: 0,
      phoneNumber: '',
    },
    rawPhoneNumber: '',
    phoneDialogVisible: false,
    phoneInput: '',
    showUnbindConfirm: false,
    pickerOptions: [
      {
        name: '男',
        code: '1',
      },
      {
        name: '女',
        code: '2',
      },
    ],
    typeVisible: false,
    genderMap: ['', '男', '女'],
  },
  onShow() {
    this.init();
  },
  init() {
    this.fetchData();
  },
  fetchData() {
    fetchPerson().then((personInfo) => {
      const rawPhone = String(personInfo.phoneNumber ?? '').trim();
      this.setData({
        personInfo: {
          ...personInfo,
          phoneNumber: rawPhone ? phoneEncryption(rawPhone) : '',
        },
        rawPhoneNumber: rawPhone,
      });
    }).catch((error) => wx.showToast({ title: error.message || '个人资料加载失败', icon: 'none' }));
  },
  onClickCell({ currentTarget }) {
    const { dataset } = currentTarget;
    const { nickName } = this.data.personInfo;

    switch (dataset.type) {
      case 'gender':
        this.setData({
          typeVisible: true,
        });
        break;
      case 'name':
        wx.navigateTo({
          url: `/pages/user/name-edit/index?name=${encodeURIComponent(nickName || '')}`,
        });
        break;
      case 'phoneNumber':
        this.setData({
          phoneDialogVisible: true,
          phoneInput: this.data.rawPhoneNumber || '',
        });
        break;
      case 'avatarUrl':
        if (config.useMock) this.toModifyAvatar();
        break;
      default: {
        break;
      }
    }
  },
  onPhoneInput(e) {
    this.setData({ phoneInput: e.detail.value });
  },
  closePhoneDialog() {
    this.setData({ phoneDialogVisible: false });
  },
  async confirmPhone() {
    if (this.savingPhone) return;
    const phone = String(this.data.phoneInput || '').trim();
    if (phone && !/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请输入正确的 11 位手机号', icon: 'none' });
      return;
    }
    this.savingPhone = true;
    try {
      if (!config.useMock) {
        await request('updateProfile', { phoneNumber: phone });
      }
      this.setData({
        phoneDialogVisible: false,
        rawPhoneNumber: phone,
        'personInfo.phoneNumber': phone ? phoneEncryption(phone) : '',
      });
      Toast({
        context: this,
        selector: '#t-toast',
        message: phone ? '绑定成功' : '已解绑手机号',
        theme: 'success',
      });
    } catch (error) {
      wx.showToast({ title: error.message || '手机号保存失败', icon: 'none' });
    } finally {
      this.savingPhone = false;
    }
  },
  async onChooseAvatar(e) {
    const tempPath = e?.detail?.avatarUrl;
    if (!tempPath || this.uploadingAvatar) return;
    this.uploadingAvatar = true;
    wx.showLoading({ title: '上传中...', mask: true });
    try {
      let uploadPath = tempPath;
      try {
        const compressed = await wx.compressImage({ src: tempPath, quality: 65 });
        if (compressed?.tempFilePath) uploadPath = compressed.tempFilePath;
      } catch {
        uploadPath = tempPath;
      }
      const extMatch = /\.([a-zA-Z0-9]+)(?:$|\?)/.exec(uploadPath);
      const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
      const contentType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const base64 = wx.getFileSystemManager().readFileSync(uploadPath, 'base64');
      const uploadRes = await request('uploadAvatar', { base64, contentType });
      const avatarUrl = uploadRes?.data?.avatarUrl;
      if (!avatarUrl) throw new Error('头像上传失败，请重试');
      await request('updateProfile', { avatarUrl });
      this.setData({ 'personInfo.avatarUrl': avatarUrl });
      Toast({
        context: this,
        selector: '#t-toast',
        message: '头像已更新',
        theme: 'success',
      });
    } catch (error) {
      wx.showToast({ title: error?.message || error?.errMsg || '头像保存失败', icon: 'none' });
    } finally {
      this.uploadingAvatar = false;
      wx.hideLoading();
    }
  },
  onClose() {
    this.setData({
      typeVisible: false,
    });
  },
  async onConfirm(e) {
    const value = Number(Array.isArray(e.detail.value) ? e.detail.value[0] : e.detail.value);
    if (!config.useMock) {
      try {
        await request('updateProfile', { gender: value });
      } catch (error) {
        wx.showToast({ title: error.message || '设置失败', icon: 'none' });
        return;
      }
    }
    this.setData(
      {
        typeVisible: false,
        'personInfo.gender': value,
      },
      () => {
        Toast({
          context: this,
          selector: '#t-toast',
          message: '设置成功',
          theme: 'success',
        });
      },
    );
  },
  async toModifyAvatar() {
    try {
      const tempFilePath = await new Promise((resolve, reject) => {
        wx.chooseImage({
          count: 1,
          sizeType: ['compressed'],
          sourceType: ['album', 'camera'],
          success: (res) => {
            const { path, size } = res.tempFiles[0];
            if (size <= 10485760) {
              resolve(path);
            } else {
              reject({ errMsg: '图片大小超出限制，请重新上传' });
            }
          },
          fail: (err) => reject(err),
        });
      });
      const tempUrlArr = tempFilePath.split('/');
      const tempFileName = tempUrlArr[tempUrlArr.length - 1];
      Toast({
        context: this,
        selector: '#t-toast',
        message: `已选择图片-${tempFileName}`,
        theme: 'success',
      });
    } catch (error) {
      if (error.errMsg === 'chooseImage:fail cancel') return;
      Toast({
        context: this,
        selector: '#t-toast',
        message: error.errMsg || error.msg || '修改头像出错了',
        theme: 'error',
      });
    }
  },
});
