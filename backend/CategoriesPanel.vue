<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({ call: Function, run: Function, busy: Boolean });
const tree = ref(null);
const target = ref(null);
const name = ref('');
const message = ref('');
const rows = computed(() => {
  function walk(nodes, depth = 0) {
    return nodes.flatMap((node) => [{ ...node, depth }, ...walk(node.children, depth + 1)]);
  }
  return walk(tree.value?.items ?? []);
});

async function load() {
  tree.value = await props.call('categories.list');
}

function select(row) {
  target.value = row;
  name.value = row.name;
  message.value = '';
}

function save() {
  return props.run(async () => {
    if (!name.value.trim()) throw new Error('请输入分类名称');
    await props.call('categories.save', { path: target.value.path, name: name.value, revision: tree.value.revision });
    target.value = null;
    message.value = '分类名称已保存';
    await load();
  });
}

const stop = watch(() => props.busy, (busy) => {
  if (!busy) {
    stop();
    void props.run(load);
  }
});
if (!props.busy) {
  stop();
  void props.run(load);
}
</script>

<template>
  <section>
    <div class="page-heading">
      <h1>商品分类</h1>
      <el-button :disabled="busy" @click="run(async () => { target = null; message = ''; await load(); })">重新加载</el-button>
    </div>
    <el-alert v-if="message" class="notice" type="success" :title="message" :closable="false" />
    <el-card v-if="target" class="notice" shadow="never">
      <el-form class="filters" label-position="top" :disabled="busy" @submit.prevent="save">
        <el-form-item label="分类名称"><el-input v-model="name" :maxlength="60" /></el-form-item>
        <el-button type="primary" native-type="submit" :loading="busy">保存名称</el-button>
        <el-button @click="target = null">取消</el-button>
      </el-form>
    </el-card>
    <el-table v-loading="busy" :data="rows" empty-text="暂无可显示的分类">
      <el-table-column label="分类名称">
        <template #default="{ row }"><span :style="{ paddingInlineStart: row.depth * 24 + 'px' }">{{ row.name }}</span></template>
      </el-table-column>
      <el-table-column label="分类编号" prop="id" min-width="110" />
      <el-table-column label="操作" width="100" align="center">
        <template #default="{ row }"><el-button link type="primary" :disabled="busy" @click="select(row)">改名</el-button></template>
      </el-table-column>
    </el-table>
  </section>
</template>
