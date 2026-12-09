import { documentRevision } from './documentRevision';

function normalize(nodes, prefix = [], parentName = '') {
  return nodes.flatMap((node, index) => {
    if (!node?.name) return [];
    const path = [...prefix, index];
    const children = normalize(Array.isArray(node.children) ? node.children : [], path, node.name);
    if (prefix.length === 1 && !node.categoryId && node.name === parentName && children.length) {
      return children;
    }
    return [{
      path,
      name: node.name,
      id: String(node.categoryId ?? node.groupId ?? node.id ?? ''),
      thumbnail: typeof node.thumbnail === 'string' ? node.thumbnail : '',
      children,
    }];
  });
}

export async function readPublicCategories(app) {
  const { data } = await app.database().collection('wholesale_categories').doc('tree').get();
  const row = Array.isArray(data) ? data[0] : data;
  if (!Array.isArray(row?.items)) throw new Error('分类树暂不可读');
  return { items: normalize(row.items), revision: await documentRevision(row.items) };
}
