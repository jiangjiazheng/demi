import { ElMessage } from 'element-plus';

export function showSuccess(message) {
  if (!message) return;
  ElMessage.closeAll();
  ElMessage({
    type: 'success',
    message,
    duration: 2600,
    showClose: true,
    customClass: 'center-toast',
  });
}

export function showError(message) {
  if (!message) return;
  ElMessage.closeAll();
  ElMessage({
    type: 'error',
    message,
    duration: 4000,
    showClose: true,
    customClass: 'center-toast',
  });
}
