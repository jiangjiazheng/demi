const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

function loadOrderConfirm() {
  const dir = resolve(__dirname, '../../pages/order/order-confirm');
  const read = (file) => readFileSync(resolve(dir, file), 'utf8');
  const jsSource = (file) => read(file).replace(/^import .*;$/gm, '');
  const quotes = [];
  const submits = [];
  const renders = [];
  const queue = (calls, params) => new Promise((res, rej) => calls.push({ params, resolve: res, reject: rej }));

  let page;
  runInNewContext(jsSource('pay.js').replace(/^export /gm, '') + '\n' + jsSource('index.js'), {
    Page: (options) => { page = options; },
    config: { useMock: false },
    dataSource: { mode: 'cloud' },
    fetchSettleDetail: (params) => queue(quotes, params),
    dispatchCommitPay: (params) => queue(submits, params),
    wx: { showToast() {}, redirectTo() {} },
    Toast() {},
  });
  page.setData = (patch, callback) => {
    Object.assign(page.data, patch);
    if (callback) renders.push(callback);
  };
  return { page, quotes, submits, renders, wxml: read('index.wxml'), wxss: read('index.wxss') };
}

test('order-confirm note dialog initializes cleanly and sits outside loading wrapper', () => {
  const { page, wxml, wxss } = loadOrderConfirm();
  assert.equal(page.data.dialogShow, false);
  assert.equal(page.data.noteDraft, '');

  // Entire 订单备注 row handles tap
  assert.match(wxml, /<view\s+class="pay-item"\s+data-storenoteindex="\{\{0\}\}"\s+bindtap="onNotes">\s*<text>订单备注<\/text>/);

  // Note dialog sits after </view> of .order-sure and binds confirm/cancel/close
  const orderSureCloseIndex = wxml.lastIndexOf('</view>');
  const noteDialogIndex = wxml.indexOf('<t-dialog\n  id="note-dialog"\n  t-class="add-notes"');
  assert.ok(orderSureCloseIndex > 0 && noteDialogIndex > orderSureCloseIndex, 'add-notes dialog should be outside .order-sure');

  const noteDialogBlock = wxml.slice(noteDialogIndex, wxml.indexOf('</t-dialog>', noteDialogIndex));
  assert.match(noteDialogBlock, /visible="\{\{dialogShow\}\}"/);
  assert.match(noteDialogBlock, /bind:confirm="onNoteConfirm"/);
  assert.match(noteDialogBlock, /bind:cancel="onNoteCancel"/);
  assert.match(noteDialogBlock, /bind:close="onNoteCancel"/);
  assert.match(noteDialogBlock, /<t-textarea[\s\S]*wx:if="\{\{dialogShow\}\}"[\s\S]*value="\{\{noteDraft\}\}"[\s\S]*bind:change="onInput"/);

  // Styles no longer depend on .order-sure ancestor
  assert.doesNotMatch(wxss, /\.order-sure\s+\.add-notes/);
  assert.match(wxss, /\.add-notes\s+\.dialog__message/);
  assert.match(wxss, /\.add-notes\s+\.dialog__button-cancel::after/);
});

test('order-confirm note dialog supports open, confirm, cancel restore, and submit remark', async () => {
  const { page, quotes, submits, renders } = loadOrderConfirm();
  const address = { addressId: 'addr-1', name: '张三' };
  const goods = { spuId: 's1', skuId: 'k1', quantity: 1, storeId: '1', storeName: '德米' };
  const tick = () => new Promise((res) => setImmediate(res));

  page.handleOptionsParams({ goodsRequestList: [goods], userAddressReq: address });
  quotes[0].resolve({
    data: {
      userAddress: address,
      settleType: 1,
      totalPayAmount: 1000,
      storeGoodsList: [{ storeId: '1', storeName: '德米', skuDetailVos: [{ ...goods, skuSpecLst: [], settlePrice: 1000 }] }],
    },
  });
  await tick();
  renders.shift()();

  // Open note dialog
  page.onNotes({ currentTarget: { dataset: { storenoteindex: 0 } } });
  assert.equal(page.data.dialogShow, true);
  assert.equal(page.data.storeNoteIndex, 0);
  assert.equal(page.data.noteDraft, '');

  // Input and confirm
  page.onInput({ detail: { value: '测试单' } });
  assert.equal(page.data.noteDraft, '测试单');
  page.onNoteConfirm();
  assert.equal(page.data.dialogShow, false);
  assert.equal(page.data.storeInfoList[0].remark, '测试单');
  assert.equal(page.data.noteDraft, '测试单');

  // Reopen, edit, and cancel -> preserves previous remark
  page.onNotes({ currentTarget: { dataset: { storenoteindex: '0' } } });
  assert.equal(page.data.dialogShow, true);
  assert.equal(page.data.noteDraft, '测试单');
  page.onInput({ detail: { value: '改坏了' } });
  assert.equal(page.data.noteDraft, '改坏了');
  page.onNoteCancel();
  assert.equal(page.data.dialogShow, false);
  assert.equal(page.data.storeInfoList[0].remark, '测试单');
  assert.equal(page.data.noteDraft, '测试单');

  // Submit passes confirmed remark
  page.submitOrder();
  assert.equal(submits.length, 1);
  assert.equal(submits[0].params.storeInfoList[0].remark, '测试单');
});
