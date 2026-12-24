// useMock 保留在 config/index.js。关闭 mock 后才使用这里的配置。
export const dataSource = {
  mode: 'cloud', // 'cloud' 或 'backend'
  cloudEnv: 'content-caterpillar-d0bmec1b4989',
  backendUrl: '',
  backendHeaders: () => ({}),
};
