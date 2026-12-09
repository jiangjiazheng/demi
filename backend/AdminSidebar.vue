<script setup>
import { ref } from 'vue';
import { defaults, saveNavigation } from './navigation';

const props = defineProps({ items: Array, active: String, busy: Boolean });
const emit = defineEmits(['select', 'configure']);
const dialog = ref(false);
const draft = ref([]);
const error = ref('');

function open() {
  draft.value = props.items.map((item) => ({ ...item }));
  error.value = '';
  dialog.value = true;
}

function move(index, offset) {
  const other = index + offset;
  [draft.value[index], draft.value[other]] = [draft.value[other], draft.value[index]];
}

function save() {
  const items = draft.value.map((item) => ({ ...item, name: item.name.trim() }));
  if (!items.some(({ visible }) => visible) || items.some(({ name }) => !name)) {
    error.value = '请填写菜单名称，并至少显示一个模块';
    return;
  }
  try {
    saveNavigation(items);
    emit('configure', items);
    dialog.value = false;
  } catch {
    error.value = '无法保存浏览器配置，请检查浏览器存储设置';
  }
}
</script>

<template>
  <aside class="admin-sidebar">
    <nav aria-label="商家后台模块" class="sidebar-nav">
      <button v-for="item in items.filter(({ visible }) => visible)" :key="item.id" type="button"
        :aria-current="active === item.id ? 'page' : undefined" :disabled="busy" @click="emit('select', item.id)">
        {{ item.name }}
      </button>
    </nav>
    <button type="button" class="sidebar-config" :disabled="busy" @click="open">配置侧边栏</button>
    <el-dialog v-model="dialog" title="配置侧边栏" width="min(580px, 94vw)" append-to-body>
      <el-alert v-if="error" :title="error" type="error" :closable="false" class="notice" />
      <div v-for="(item, index) in draft" :key="item.id" class="nav-setting">
        <label><input v-model="item.visible" type="checkbox" /> 显示</label>
        <el-input v-model="item.name" :maxlength="24" :aria-label="'菜单名称 ' + (index + 1)" />
        <el-button :disabled="index === 0" @click="move(index, -1)">上移</el-button>
        <el-button :disabled="index === draft.length - 1" @click="move(index, 1)">下移</el-button>
      </div>
      <template #footer>
        <el-button @click="draft = defaults()">恢复默认</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </aside>
</template>
