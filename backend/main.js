import { createApp } from 'vue';
import {
  ElAlert, ElButton, ElCard, ElCheckbox, ElCheckboxGroup, ElCol, ElConfigProvider, ElContainer,
  ElDatePicker, ElDescriptions, ElDescriptionsItem, ElDialog, ElDivider, ElForm, ElFormItem, ElHeader, ElImage,
  ElInput, ElInputNumber, ElLoading, ElMain, ElOption, ElRadio, ElRadioButton, ElRadioGroup, ElRow, ElSelect,
  ElSwitch, ElTable, ElTableColumn, ElTag,
} from 'element-plus';
import 'element-plus/dist/index.css';
import App from './App.vue';
import './style.css';

const app = createApp(App);
for (const component of [
  ElAlert, ElButton, ElCard, ElCheckbox, ElCheckboxGroup, ElCol, ElConfigProvider, ElContainer,
  ElDatePicker, ElDescriptions, ElDescriptionsItem, ElDialog, ElDivider, ElForm, ElFormItem, ElHeader, ElImage,
  ElInput, ElInputNumber, ElMain, ElOption, ElRadio, ElRadioButton, ElRadioGroup, ElRow, ElSelect,
  ElSwitch, ElTable, ElTableColumn, ElTag,
]) {
  app.use(component);
}
app.use(ElLoading);
app.mount('#root');
