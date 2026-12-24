// Multiple requests can belong to the same screen action. Only the last one
// to finish may dismiss the native overlay.
let pending = 0;

export async function withRequestLoading(task, title = '加载中…') {
  if (pending === 0) wx.showLoading({ title, mask: true });
  pending += 1;
  try {
    return await task();
  } finally {
    pending -= 1;
    if (pending === 0) wx.hideLoading();
  }
}
