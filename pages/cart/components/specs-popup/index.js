Component({
  options: {
    addGlobalClass: true,
    multipleSlots: true, // 在组件定义时的选项中启用多slot支持
  },

  properties: {
    show: {
      type: Boolean,
      value: false,
    },
    value: {
      type: String,
      value: '',
    },
    title: {
      type: String,
      observer(newVal) {
        this.setData({ 'goods.title': newVal });
      },
    },
    price: {
      type: String,
      value: '',
      observer(newVal) {
        this.setData({ 'goods.price': newVal });
      },
    },
    thumb: {
      type: String,
      value: '',
      observer(newVal) {
        this.setData({ 'goods.thumb': newVal });
      },
    },
    thumbMode: {
      type: String,
      value: 'aspectFit',
    },
    zIndex: {
      type: Number,
      value: 99,
    },
    specs: {
      type: Array,
      value: [],
    },
    skuOptions: {
      type: Array,
      value: [],
    },
    currentSkuId: {
      type: String,
      value: '',
      observer(newVal) {
        this.setData({ selectedSkuId: newVal });
      },
    },
  },

  data: {
    selectedSkuId: '',
    goods: {
      title: '',
      thumb: '',
      price: '',
      hideKey: {
        originPrice: true,
        tags: true,
        specs: true,
        num: true,
      },
    },
  },
  methods: {
    selectSku(e) {
      const { sku } = e.currentTarget.dataset;
      if (!sku || Number(sku.stockQuantity) <= 0) return;
      this.setData({
        selectedSkuId: sku.skuId,
        'goods.price': sku.price,
        ...(sku.thumb ? { 'goods.thumb': sku.thumb } : {}),
      });
    },

    confirmAction() {
      const { selectedSkuId, currentSkuId, skuOptions } = this.data;
      if (skuOptions.length > 1 && selectedSkuId && selectedSkuId !== currentSkuId) {
        this.triggerEvent('switchsku', { newSkuId: selectedSkuId });
        return;
      }
      this.onClose();
    },

    onClose() {
      this.triggerEvent('close');
    },

    onCloseOver() {
      this.triggerEvent('closeover');
    },
  },
});
