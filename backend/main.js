import { createApp } from 'vue';
import {
  ElAlert, ElButton, ElCard, ElConfigProvider, ElContainer, ElDatePicker, ElDescriptions,
  ElDescriptionsItem, ElDialog, ElForm, ElFormItem, ElHeader, ElInput, ElLoading, ElMain,
  ElOption, ElSelect, ElTable, ElTableColumn, ElTag,
} from 'element-plus';
import 'element-plus/dist/index.css';
import App from './App.vue';
import './style.css';

const app = createApp(App);
for (const component of [
  ElAlert, ElButton, ElCard, ElConfigProvider, ElContainer, ElDatePicker, ElDescriptions,
  ElDescriptionsItem, ElDialog, ElForm, ElFormItem, ElHeader, ElInput, ElMain, ElOption,
  ElSelect, ElTable, ElTableColumn, ElTag,
]) {
  app.use(component);
}
app.use(ElLoading);
app.mount('#root');
