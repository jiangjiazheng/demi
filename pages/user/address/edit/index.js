import Toast from 'tdesign-miniprogram/toast/index';
import { fetchDeliveryAddress, saveDeliveryAddress } from '../../../../services/address/fetchAddress';
import { areaData, config } from '../../../../config/index';
import { resolveAddress, rejectAddress } from '../../../../services/address/edit';

const innerPhoneReg = '^1(?:3\\d|4[4-9]|5[0-35-9]|6[67]|7[0-8]|8\\d|9\\d)\\d{8}$';
const innerNameReg = '^[a-zA-Z\\d\\u4e00-\\u9fa5\\s()（）\\-·./]+$';
const labelsOptions = [
  { id: 0, name: '家' },
  { id: 1, name: '公司' },
];

Page({
  options: {
    multipleSlots: true,
  },
  externalClasses: ['theme-wrapper-class'],
  data: {
    locationState: {
      labelIndex: null,
      addressId: '',
      addressTag: '',
      cityCode: '',
      cityName: '',
      countryCode: '',
      countryName: '',
      detailAddress: '',
      districtCode: '',
      districtName: '',
      isDefault: false,
      name: '',
      phone: '',
      provinceCode: '',
      provinceName: '',
      isEdit: false,
      isOrderDetail: false,
      isOrderSure: false,
    },
    areaData: areaData,
    labels: labelsOptions,
    areaPickerVisible: false,
    submitActive: false,
    visible: false,
    labelValue: '',
    columns: 3,
  },
  privateData: {
    verifyTips: '',
  },
  onLoad(options) {
    const { id } = options;
    this.getOpenerEventChannel?.()?.on('onWeixinAddressPassed', (address) => {
      this.getWeixinAddress({ detail: address });
    });
    this.init(id);
  },

  onUnload() {
    if (!this.hasSava) {
      rejectAddress();
    }
  },

  hasSava: false,

  init(id) {
    if (id) {
      this.editAddressId = config.useMock ? Number(id) : id;
      this.getAddressDetail();
    }
  },
  getAddressDetail() {
    this.setData({ addressLoading: true, addressLoadError: false });
    return fetchDeliveryAddress(this.editAddressId).then((detail) => {
      this.setData({ locationState: detail }, () => {
        const { isLegal, tips } = this.onVerifyInputLegal();
        this.setData({ submitActive: isLegal });
        this.privateData.verifyTips = tips;
      });
    }).catch((error) => {
      this.setData({ addressLoadError: true });
      wx.showToast({ title: error.message || '地址加载失败', icon: 'none' });
    }).finally(() => this.setData({ addressLoading: false }));
  },
  onInputValue(e) {
    const { item } = e.currentTarget.dataset;
    if (item === 'address') {
      const { selectedOptions = [] } = e.detail;
      if (selectedOptions.length < 3) return;
      this.setData(
        {
          'locationState.provinceCode': selectedOptions[0].value,
          'locationState.provinceName': selectedOptions[0].label,
          'locationState.cityName': selectedOptions[1].label,
          'locationState.cityCode': selectedOptions[1].value,
          'locationState.districtCode': selectedOptions[2].value,
          'locationState.districtName': selectedOptions[2].label,
          areaPickerVisible: false,
        },
        () => {
          const { isLegal, tips } = this.onVerifyInputLegal();
          this.setData({
            submitActive: isLegal,
          });
          this.privateData.verifyTips = tips;
        },
      );
    } else {
      const { value = '' } = e.detail;
      this.setData(
        {
          [`locationState.${item}`]: value,
        },
        () => {
          const { isLegal, tips } = this.onVerifyInputLegal();
          this.setData({
            submitActive: isLegal,
          });
          this.privateData.verifyTips = tips;
        },
      );
    }
  },
  onPickArea() {
    this.setData({ areaPickerVisible: true });
  },
  onCloseArea() {
    this.setData({ areaPickerVisible: false });
  },
  onPickLabels(e) {
    const { item } = e.currentTarget.dataset;
    const {
      locationState: { labelIndex = undefined },
      labels = [],
    } = this.data;
    let payload = {
      labelIndex: item,
      addressTag: labels[item].name,
    };
    if (item === labelIndex) {
      payload = { labelIndex: null, addressTag: '' };
    }
    this.setData({
      'locationState.labelIndex': payload.labelIndex,
      'locationState.addressTag': payload.addressTag,
    });
  },
  addLabels() {
    this.setData({
      visible: true,
    });
  },
  confirmHandle() {
    const { labels, labelValue } = this.data;
    this.setData({
      visible: false,
      labels: [...labels, { id: labels[labels.length - 1].id + 1, name: labelValue }],
      labelValue: '',
    });
  },
  cancelHandle() {
    this.setData({
      visible: false,
      labelValue: '',
    });
  },
  onCheckDefaultAddress({ detail }) {
    const { value } = detail;
    this.setData({
      'locationState.isDefault': value,
    });
  },

  onVerifyInputLegal() {
    const { name, phone, detailAddress, provinceName, cityName, districtName } = this.data.locationState;
    const nameRegExp = new RegExp(innerNameReg);
    const phoneRegExp = new RegExp(innerPhoneReg);

    if (!name || !name.trim()) {
      return {
        isLegal: false,
        tips: '请填写收货人',
      };
    }
    if (!nameRegExp.test(name)) {
      return {
        isLegal: false,
        tips: '收货人仅支持中文、英文、数字及常用符号',
      };
    }
    if (!phone || !phone.trim()) {
      return {
        isLegal: false,
        tips: '请填写手机号',
      };
    }
    if (!phoneRegExp.test(phone)) {
      return {
        isLegal: false,
        tips: '请填写正确的手机号',
      };
    }
    if (!provinceName?.trim() || !cityName?.trim() || !districtName?.trim()) {
      return {
        isLegal: false,
        tips: '请选择省市区信息',
      };
    }
    if (!detailAddress || !detailAddress.trim()) {
      return {
        isLegal: false,
        tips: '请完善详细地址',
      };
    }
    if (detailAddress && detailAddress.trim().length > 50) {
      return {
        isLegal: false,
        tips: '详细地址不能超过50个字符',
      };
    }
    return {
      isLegal: true,
      tips: '添加成功',
    };
  },

  builtInSearch({ code, name }) {
    return new Promise((resolve, reject) => {
      wx.getSetting({
        success: (res) => {
          if (res.authSetting[code] === false) {
            wx.showModal({
              title: `获取${name}失败`,
              content: `获取${name}失败，请在【右上角】-小程序【设置】项中，将【${name}】开启。`,
              confirmText: '去设置',
              confirmColor: '#FA550F',
              cancelColor: '取消',
              success(res) {
                if (res.confirm) {
                  wx.openSetting({
                    success(settingRes) {
                      if (settingRes.authSetting[code] === true) {
                        resolve();
                      } else {
                        console.warn('用户未打开权限', name, code);
                        reject();
                      }
                    },
                  });
                } else {
                  reject();
                }
              },
              fail() {
                reject();
              },
            });
          } else {
            resolve();
          }
        },
        fail() {
          reject();
        },
      });
    });
  },

  parseChosenLocation(rawAddress = '', rawName = '') {
    let rest = String(rawAddress || '').trim().replace(/^中国/, '').trim();
    const name = String(rawName || '').trim();
    const combined = `${rest} ${name}`.trim();
    const parsed = {
      provinceName: '',
      provinceCode: '',
      cityName: '',
      cityCode: '',
      districtName: '',
      districtCode: '',
      detailAddress: '',
    };

    const setDistrict = (province, city, district) => {
      parsed.provinceName = province.label;
      parsed.provinceCode = province.value;
      parsed.cityName = city.label;
      parsed.cityCode = city.value;
      if (district) {
        parsed.districtName = district.label;
        parsed.districtCode = district.value;
      }
    };

    // 1. 优先按 省 -> 市 -> 区 匹配
    let matchedProv = areaData.find((p) => rest.includes(p.label));
    if (!matchedProv) {
      matchedProv = areaData.find((p) => {
        const short = p.label.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '');
        return short.length >= 2 && rest.startsWith(short);
      });
    }

    if (matchedProv) {
      const idx = rest.indexOf(matchedProv.label);
      if (idx >= 0) {
        rest = rest.slice(idx + matchedProv.label.length);
      } else {
        const short = matchedProv.label.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '');
        if (rest.startsWith(short)) rest = rest.slice(short.length);
      }
      const cities = Array.isArray(matchedProv.children) ? matchedProv.children : [];
      let matchedCity = cities.find((c) => rest.startsWith(c.label)) || cities.find((c) => rest.includes(c.label));
      if (matchedCity) {
        const ci = rest.indexOf(matchedCity.label);
        if (ci >= 0) rest = rest.slice(ci + matchedCity.label.length);
      } else if (cities.length === 1 && cities[0].label === matchedProv.label) {
        matchedCity = cities[0];
      }
      if (matchedCity) {
        const districts = Array.isArray(matchedCity.children) ? matchedCity.children : [];
        const matchedDist = districts.find((d) => rest.startsWith(d.label)) || districts.find((d) => rest.includes(d.label));
        if (matchedDist) {
          const di = rest.indexOf(matchedDist.label);
          if (di >= 0) rest = rest.slice(di + matchedDist.label.length);
        }
        setDistrict(matchedProv, matchedCity, matchedDist);
      } else {
        parsed.provinceName = matchedProv.label;
        parsed.provinceCode = matchedProv.value;
      }
    }

    // 2. 省略省名时，全表按市名反推省和区
    if (!parsed.cityCode) {
      outerCity: for (const p of areaData) {
        for (const c of p.children || []) {
          if (c.label.length >= 2 && combined.includes(c.label)) {
            const districts = Array.isArray(c.children) ? c.children : [];
            const d = districts.find((item) => combined.includes(item.label));
            setDistrict(p, c, d);
            const ci = rest.indexOf(c.label);
            if (ci >= 0) rest = rest.slice(ci + c.label.length);
            if (d) {
              const di = rest.indexOf(d.label);
              if (di >= 0) rest = rest.slice(di + d.label.length);
            }
            break outerCity;
          }
        }
      }
    }

    // 3. 仍未匹配到区县时，全表匹配完整区县名（如「花都区」）或括注/简称（如「时代天境(花都)」）
    if (!parsed.districtCode) {
      let fallback = null;
      outerDist: for (const p of areaData) {
        for (const c of p.children || []) {
          for (const d of c.children || []) {
            if (d.label.length >= 2 && combined.includes(d.label)) {
              setDistrict(p, c, d);
              const di = rest.indexOf(d.label);
              if (di >= 0) rest = rest.slice(di + d.label.length);
              break outerDist;
            }
            if (!fallback) {
              const short = d.label.replace(/(区|县|市)$/, '');
              if (short.length >= 2 && combined.includes(short)) {
                fallback = { p, c, d };
              }
            }
          }
        }
      }
      if (!parsed.districtCode && fallback) {
        setDistrict(fallback.p, fallback.c, fallback.d);
      }
    }

    rest = rest.trim();
    const detail = rest && name && !rest.includes(name) && !name.includes(rest)
      ? `${rest}${name}` : (name.length > rest.length ? name : rest);
    parsed.detailAddress = detail.slice(0, 50);
    return parsed;
  },

  onSearchAddress() {
    this.builtInSearch({ code: 'scope.userLocation', name: '地址位置' }).then(() => {
      wx.chooseLocation({
        success: (res) => {
          if (res.name || res.address) {
            const parsed = this.parseChosenLocation(res.address, res.name);
            const { locationState } = this.data;
            const nextState = {
              ...locationState,
              provinceName: parsed.provinceName || locationState.provinceName,
              provinceCode: parsed.provinceCode || locationState.provinceCode,
              cityName: parsed.cityName || locationState.cityName,
              cityCode: parsed.cityCode || locationState.cityCode,
              districtName: parsed.districtName || locationState.districtName,
              districtCode: parsed.districtCode || locationState.districtCode,
              detailAddress: parsed.detailAddress || locationState.detailAddress,
              latitude: res.latitude,
              longitude: res.longitude,
            };
            this.setData({ locationState: nextState, areaPickerVisible: !nextState.districtName }, () => {
              const { isLegal, tips } = this.onVerifyInputLegal();
              this.setData({ submitActive: isLegal });
              this.privateData.verifyTips = tips;
              if (!nextState.districtName) {
                wx.showToast({ title: '请选择省市区', icon: 'none' });
              }
            });
          } else {
            Toast({
              context: this,
              selector: '#t-toast',
              message: '地点为空，请重新选择',
              icon: '',
              duration: 1000,
            });
          }
        },
        fail: (res) => {
          console.warn(`wx.chooseLocation fail: ${JSON.stringify(res)}`);
          if (res.errMsg !== 'chooseLocation:fail cancel') {
            Toast({
              context: this,
              selector: '#t-toast',
              message: res.errMsg || '地点错误，请重新选择',
              icon: '',
              duration: 1500,
            });
          }
        },
      });
    });
  },
  async formSubmit() {
    if (this.saving || this.hasSava || this.data.addressLoading || this.data.addressLoadError) return;
    const { submitActive } = this.data;
    if (!submitActive) {
      Toast({
        context: this,
        selector: '#t-toast',
        message: this.privateData.verifyTips,
        icon: '',
        duration: 1000,
      });
      return;
    }
    const { locationState } = this.data;

    const address = {
      saasId: '88888888',
      uid: `88888888205500`,
      authToken: null,
      id: locationState.addressId,
      addressId: locationState.addressId,
      phone: locationState.phone,
      name: locationState.name,
      countryName: locationState.countryName,
      countryCode: locationState.countryCode,
      provinceName: locationState.provinceName,
      provinceCode: locationState.provinceCode,
      cityName: locationState.cityName,
      cityCode: locationState.cityCode,
      districtName: locationState.districtName,
      districtCode: locationState.districtCode,
      detailAddress: locationState.detailAddress,
      isDefault: locationState.isDefault ? 1 : 0,
      addressTag: locationState.addressTag,
      latitude: locationState.latitude,
      longitude: locationState.longitude,
      storeId: null,
    };
    this.saving = true;
    try {
      const saved = config.useMock ? address : await saveDeliveryAddress(address);
      if (!config.useMock && !(saved?.addressId || saved?.id)) {
        throw new Error('保存接口未返回收货地址编号');
      }
      this.hasSava = true;
      wx.navigateBack({
        delta: 1,
        success: () => resolveAddress(saved),
        fail: () => {
          wx.showToast({ title: '地址已保存，请返回地址列表', icon: 'none' });
          resolveAddress(saved);
        },
      });
    } catch (error) {
      wx.showToast({ title: error.message || '地址保存失败', icon: 'none' });
    } finally {
      this.saving = false;
    }
  },

  getWeixinAddress(e) {
    const { locationState } = this.data;
    const weixinAddress = e.detail;
    this.setData(
      {
        locationState: { ...locationState, ...weixinAddress },
      },
      () => {
        const { isLegal, tips } = this.onVerifyInputLegal();
        this.setData({
          submitActive: isLegal,
        });
        this.privateData.verifyTips = tips;
      },
    );
  },
});
