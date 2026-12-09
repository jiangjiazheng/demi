// useMock 保留在 config/index.js。关闭 mock 后才使用这里的配置。
export const dataSource = {
  mode: 'cloud', // 'cloud' 或 'backend'
  cloudEnv: 'quixotic-lemming-d9e3ynpf934570b',
  backendUrl: '',
  backendHeaders: () => ({}),
};
