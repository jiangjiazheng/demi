// 统一使用真实云端数据源配置。
export const dataSource = {
  mode: 'cloud', // 'cloud' 或 'backend'
  cloudEnv: 'content-caterpillar-d0bmec1b4989',
  backendUrl: '',
  backendHeaders: () => ({}),
};
