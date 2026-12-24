<script setup>
import { computed, onDeactivated, ref, watch } from 'vue';

import { ElMessageBox } from 'element-plus';
import { showSuccess } from './toast';

const props = defineProps({ call: Function, run: Function, busy: Boolean, manage: Boolean, batchRemovalAvailable: Boolean, editAvailable: Boolean, readPublic: Function });
const tree = ref(null);
const categoryTable = ref(null);
const selection = ref([]);
const target = ref(null);
const name = ref('');
const thumbnail = ref('');
const usedFallback = ref(false);
const preview = computed(() => /^https:\/\/\S+$/.test(thumbnail.value.trim()) ? thumbnail.value.trim() : '');
const rows = computed(() => {
  function walk(nodes, depth = 0, parentName = '') {
    return nodes.flatMap((node) => {
      if (!props.manage && depth === 1 && node.name === parentName && node.children.length) {
        return walk(node.children, depth, parentName);
      }
      return [{ ...node, depth }, ...walk(node.children, depth + 1, node.name)];
    });
  }
  return walk(tree.value?.items ?? []);
});

function clearSelection() {
  selection.value = [];
  categoryTable.value?.clearSelection();
}

onDeactivated(clearSelection);

async function load() {
  clearSelection();
  try {
    tree.value = await props.readPublic();
    usedFallback.value = false;
  } catch {
    if (!props.editAvailable) throw new Error('无法直读分类，请核对数据库读取权限');
    tree.value = await props.call('categories.list');
    usedFallback.value = true;
  }
}

function select(row) {
  target.value = row;
  name.value = row.name;
  thumbnail.value = row.thumbnail || '';
}

function add(row) {
  target.value = { creating: true, path: row?.path ?? [] };
  name.value = '';
  thumbnail.value = '';
}

async function remove(row) {
  const confirmed = await ElMessageBox.confirm('确定删除「' + row.name + '」？', '删除分类', {
    type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消',
  }).then(() => true, () => false);
  if (!confirmed) return;
  return props.run(async () => {
    await props.call('categories.delete', { path: row.path, revision: tree.value.revision });
    target.value = null;
    showSuccess('分类已删除');
    await load();
  });
}

const canRemove = (row) => !row.children.length;

async function removeSelected() {
  if (props.busy || !props.manage || !props.batchRemovalAvailable) return;
  const paths = selection.value.filter(canRemove).map(row => row.path);
  if (!paths.length || paths.length > 50) return;
  const revision = tree.value.revision;
  return props.run(async () => {
    const confirmed = await ElMessageBox.confirm(`确定删除选中的 ${paths.length} 个分类？`, '批量删除分类', {
      type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消',
    }).then(() => true, () => false);
    if (!confirmed) return;
    clearSelection();
    const { removed } = await props.call('categories.deleteBatch', { paths, revision });
    target.value = null;
    showSuccess(`已删除 ${removed} 个分类`);
    await load();
  });
}

function save() {
  return props.run(async () => {
    if (!name.value.trim()) throw new Error('请输入分类名称');
    const draft = target.value;
    const revision = tree.value.revision;
    await props.call(draft.creating ? 'categories.create' : 'categories.save', {
      path: draft.path, name: name.value.trim(), thumbnail: props.manage ? thumbnail.value.trim() : undefined, revision,
    });
    target.value = null;
    showSuccess('分类已保存');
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
      <el-button v-if="manage" type="primary" :disabled="busy || !tree" @click="add()">新增一级分类</el-button>
      <el-button v-if="manage && batchRemovalAvailable" type="danger" plain
        :disabled="busy || !selection.length || selection.length > 50" @click="removeSelected">
        批量删除{{ selection.length ? `（${selection.length}）` : '' }}
      </el-button>
      <el-button :disabled="busy" @click="run(async () => { target = null; await load(); })">重新加载</el-button>
    </div>
    <el-alert v-if="selection.length > 50" class="notice" type="warning" :closable="false" title="每次最多删除 50 个分类，请减少勾选项。" />
    <el-alert v-if="usedFallback" class="notice" type="info" :closable="false"
      title="分类暂无法直读，当前通过管理服务读取。" />
    <el-alert v-if="tree && !manage && editAvailable" class="notice" type="info" :closable="false"
      title="当前云函数仅支持改名。部署新版 wholesale_admin 后可新增、编辑图片和删除分类。" />
    <el-card v-if="target" class="notice" shadow="never">
      <el-form class="filters" label-position="top" :disabled="busy" @submit.prevent="save">
        <el-form-item label="分类名称"><el-input v-model="name" :maxlength="60" /></el-form-item>
        <el-form-item v-if="manage" label="分类图片地址">
          <el-input v-model="thumbnail" placeholder="https:// 或 cloud://" maxlength="2048" clearable />
        </el-form-item>
        <el-form-item v-if="manage && preview" label="图片预览">
          <el-image :src="preview" fit="contain" style="width: 88px; height: 88px">
            <template #error>图片无法加载</template>
          </el-image>
        </el-form-item>
        <el-button type="primary" native-type="submit" :loading="busy">保存分类</el-button>
        <el-button @click="target = null">取消</el-button>
      </el-form>
    </el-card>
    <el-table ref="categoryTable" v-loading="busy" :data="rows" empty-text="暂无可显示的分类"
      @selection-change="selection = $event">
      <el-table-column v-if="manage && batchRemovalAvailable" type="selection" width="48" :selectable="canRemove" />
      <el-table-column label="分类名称">
        <template #default="{ row }"><span :style="{ paddingInlineStart: row.depth * 24 + 'px' }">{{ row.name }}</span></template>
      </el-table-column>
      <el-table-column v-if="manage" label="图片" width="80">
        <template #default="{ row }">
          <el-image v-if="row.thumbnail?.startsWith('https://')" :src="row.thumbnail" fit="cover" lazy
            style="width: 44px; height: 44px"><template #error>—</template></el-image>
          <span v-else :title="row.thumbnail || undefined">{{ row.thumbnail ? '云存储' : '—' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="分类编号" prop="id" min-width="110" />
      <el-table-column label="操作" width="230" align="center">
        <template #default="{ row }">
          <el-button v-if="editAvailable" link type="primary" :disabled="busy" @click="select(row)">{{ manage ? '编辑' : '改名' }}</el-button>
          <el-button v-if="manage && row.path.length < 3" link type="primary" :disabled="busy" @click="add(row)">新增子分类</el-button>
          <el-button v-if="manage" link type="danger" :disabled="busy || !canRemove(row)" @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>
  </section>
</template>
