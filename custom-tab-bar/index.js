import TabMenu from './data';
import { cartCount, fetchCartGroupData } from '../services/cart/cart';

let pendingFromIndex = null;

function normalizeCount(count) {
  const value = Math.floor(Number(count) || 0);
  return value > 0 ? value : 0;
}

Component({
  data: {
    active: 0,
    indicatorIndex: 0,
    animateIndicator: false,
    list: TabMenu,
    cartCount: 0,
  },

  methods: {
    onChange(event) {
      const nextIndex = Number(
        event?.detail?.value ?? event?.currentTarget?.dataset?.index,
      );
      if (
        !Number.isInteger(nextIndex) ||
        nextIndex < 0 ||
        nextIndex >= this.data.list.length ||
        nextIndex === this.data.active
      ) {
        return;
      }
      pendingFromIndex = this.data.active;
      this.setData({
        active: nextIndex,
        indicatorIndex: nextIndex,
        animateIndicator: true,
      });
      const targetUrl = this.data.list[nextIndex].url;
      wx.switchTab({
        url: targetUrl.startsWith('/') ? targetUrl : `/${targetUrl}`,
      });
    },

    setCartCount(count) {
      this._cartCountSeq = (this._cartCountSeq || 0) + 1;
      const next = normalizeCount(count);
      if (next !== this.data.cartCount) {
        this.setData({ cartCount: next });
      }
    },

    refreshCartCount() {
      const seq = (this._cartCountSeq || 0) + 1;
      this._cartCountSeq = seq;
      return fetchCartGroupData({ previewPrices: false }, { silent: true })
        .then(({ data }) => {
          if (this._cartCountSeq !== seq) return;
          const next = normalizeCount(cartCount(data));
          if (next !== this.data.cartCount) {
            this.setData({ cartCount: next });
          }
        })
        .catch(() => {});
    },

    init() {
      const page = getCurrentPages().pop();
      const route = page ? page.route.split('?')[0] : '';
      const active = this.data.list.findIndex(
        (item) =>
          (item.url.startsWith('/') ? item.url.substr(1) : item.url) ===
          `${route}`,
      );
      if (this._slideTimer) {
        clearTimeout(this._slideTimer);
        this._slideTimer = null;
      }
      if (
        pendingFromIndex !== null &&
        pendingFromIndex !== active &&
        pendingFromIndex >= 0 &&
        active >= 0
      ) {
        const from = pendingFromIndex;
        pendingFromIndex = null;
        this.setData({
          active,
          indicatorIndex: from,
          animateIndicator: false,
        });
        this._slideTimer = setTimeout(() => {
          this._slideTimer = null;
          this.setData({
            indicatorIndex: active,
            animateIndicator: true,
          });
        }, 20);
      } else {
        pendingFromIndex = null;
        this.setData({
          active,
          indicatorIndex: active >= 0 ? active : 0,
          animateIndicator: false,
        });
      }
      if (route !== 'pages/cart/index') {
        this.refreshCartCount();
      }
    },
  },
});
