<script setup>
import { ref } from 'vue';
import { showError, showSuccess } from './toast';

const props = defineProps({
  orderNo: String,
  reference: String,
  call: { type: Function, required: true },
  busy: Boolean,
});
const emit = defineEmits(['saved']);
const role = ref('');
const saved = ref('');
const label = ref('');
const savedLabel = ref('');
const savedUpdatedAt = ref(null);
const roles = ref([]);
const pending = ref(false);

async function update(save = false) {
  pending.value = true;
  try {
    const target = props.orderNo ? { orderNo: props.orderNo } : { reference: props.reference };
    const data = await props.call(save ? 'customers.pricing.save' : 'customers.pricing.get', {
      ...target, ...(save ? { role: role.value, label: label.value, expectedUpdatedAt: savedUpdatedAt.value } : {}),
    });
    if (!save) roles.value = data.roles || [];
    role.value = saved.value = data.role;
    label.value = savedLabel.value = data.label || '';
    savedUpdatedAt.value = data.updatedAt ?? null;
    if (save) {
      showSuccess('客户定价角色已保存');
      emit('saved');
    }
  } catch (reason) {
    showError(reason.message || '客户定价角色操作失败');
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <section class="notice">
    <el-button v-if="!saved" :loading="pending" :disabled="busy" @click="update()">核对客户当前定价角色</el-button>
    <el-form v-else label-position="top" class="filters" :disabled="busy || pending" @submit.prevent="update(true)">
      <el-form-item label="客户定价角色">
        <el-select v-model="role">
          <el-option value="retail" label="散客" />
          <el-option v-if="saved === 'largeCustomer'" value="largeCustomer" label="旧版大客户" disabled />
          <el-option v-for="option in roles" :key="option.id" :value="option.id" :label="option.name" />
        </el-select>
      </el-form-item>
      <el-form-item label="客户备注">
        <el-input v-model.trim="label" maxlength="40" placeholder="选填，如店名/联系人" />
      </el-form-item>
      <el-button native-type="submit" :loading="pending" :disabled="role === saved && label === savedLabel">确认分配</el-button>
    </el-form>
  </section>
</template>
