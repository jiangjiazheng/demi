<script setup>
import { reactive, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { showError, showSuccess } from './toast';

const props = defineProps({
  call: { type: Function, required: true },
  run: { type: Function, required: true },
  busy: Boolean,
});

const stores = ref([]);
const loaded = ref(false);
const dialogOpen = ref(false);
const editingId = ref('');
const editingDefault = ref(false);
const form = reactive({ name: '', phone: '', address: '', remark: '', enabled: true });

async function load() {
  const data = await props.call('stores.list');
  stores.value = Array.isArray(data?.stores) ? data.stores : [];
  loaded.value = true;
}

function openCreate() {
  editingId.value = '';
  editingDefault.value = false;
  Object.assign(form, { name: '', phone: '', address: '', remark: '', enabled: true });
  dialogOpen.value = true;
}

function openEdit(row) {
  editingId.value = row.id;
  editingDefault.value = Boolean(row.isDefault);
  Object.assign(form, {
    name: row.name || '',
    phone: row.phone || '',
    address: row.address || '',
    remark: row.remark || '',
    enabled: row.enabled !== false,
  });
  dialogOpen.value = true;
}

function submit() {
  if (!form.name.trim()) {
    showError('请输入店铺名称');
    return;
  }
  return props.run(async () => {
    const action = editingId.value ? 'stores.save' : 'stores.create';
    const data = await props.call(action, {
      ...(editingId.value ? { id: editingId.value } : {}),
      name: form.name.trim(),
      phone: form.phone.trim(),
      address: form.address.trim(),
      remark: form.remark.trim(),
      enabled: editingDefault.value ? true : form.enabled,
    });
    if (Array.isArray(data?.stores)) stores.value = data.stores;
    else await load();
    dialogOpen.value = false;
    showSuccess(editingId.value ? '店铺信息已保存' : '店铺已创建');
  });
}

async function remove(row) {
  if (row.isDefault) return;
  const accepted = await ElMessageBox.confirm(
    `确定删除店铺「${row.name}」吗？若该店铺下仍有未归档商品将无法删除。`,
    '删除店铺',
    { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' },
  ).then(() => true, () => false);
  if (!accepted) return;
  return props.run(async () => {
    const data = await props.call('stores.delete', { id: row.id });
    if (Array.isArray(data?.stores)) stores.value = data.stores;
    else await load();
    showSuccess('店铺已删除');
  });
}

const stop = watch(() => props.busy, (busy) => {
  if (!busy) {
    stop();
    void props.run(load);
  }
}, { immediate: false });
if (!props.busy) {
  stop();
  void props.run(load);
}
</script>

<template>
  <section>
    <div class="page-heading">
      <h1>店铺管理</h1>
      <el-button type="primary" :disabled="busy" @click="openCreate">新增店铺</el-button>
      <el-button :disabled="busy" @click="run(load)">刷新</el-button>
    </div>

    <el-dialog v-model="dialogOpen" :title="editingId ? '编辑店铺' : '新增店铺'" width="min(520px, 94vw)"
      :close-on-click-modal="!busy" :show-close="!busy">
      <el-form label-position="top" :disabled="busy" @submit.prevent="submit">
        <el-form-item label="店铺名称">
          <el-input v-model="form.name" maxlength="40" placeholder="例如：德米批发部、花都分店" />
        </el-form-item>
        <el-form-item label="联系电话">
          <el-input v-model="form.phone" maxlength="32" placeholder="选填" />
        </el-form-item>
        <el-form-item label="店铺地址">
          <el-input v-model="form.address" maxlength="120" placeholder="选填" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.remark" type="textarea" :rows="2" maxlength="120" placeholder="选填" />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="form.enabled" :disabled="editingDefault">
            <el-option :value="true" label="启用" />
            <el-option :value="false" label="停用" />
          </el-select>
        </el-form-item>
        <el-button type="primary" native-type="submit" :loading="busy">保存店铺</el-button>
        <el-button @click="dialogOpen = false">取消</el-button>
      </el-form>
    </el-dialog>

    <el-table v-loading="busy" :data="stores" :empty-text="loaded ? '暂无店铺' : '加载中…'" stripe>
      <el-table-column label="店铺名称" min-width="160">
        <template #default="{ row }">
          <span>{{ row.name }}</span>
          <el-tag v-if="row.isDefault" size="small" type="primary" style="margin-left: 8px">默认</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="店铺编号" prop="id" min-width="140" />
      <el-table-column label="联系电话" min-width="130">
        <template #default="{ row }">{{ row.phone || '—' }}</template>
      </el-table-column>
      <el-table-column label="店铺地址" min-width="200">
        <template #default="{ row }">{{ row.address || '—' }}</template>
      </el-table-column>
      <el-table-column label="备注" min-width="140">
        <template #default="{ row }">{{ row.remark || '—' }}</template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.enabled !== false ? 'success' : 'info'">{{ row.enabled !== false ? '启用' : '停用' }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="130" fixed="right" align="center">
        <template #default="{ row }">
          <el-button link type="primary" :disabled="busy" @click="openEdit(row)">编辑</el-button>
          <el-button v-if="!row.isDefault" link type="danger" :disabled="busy" @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>
  </section>
</template>
