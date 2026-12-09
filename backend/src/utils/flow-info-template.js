/**
 * 极简模板:
 *   {var}        变量, 未定义时为空字符串
 *   [ ... ]      条件片段, 其中任一变量为空时整段不输出 (不支持嵌套)
 *   \[ \] \{ \}  字面量括号
 *   \n           换行
 *   \\           反斜杠
 */

const ESCAPES = { n: '\n', t: '\t' };

function isEmpty(value) {
    return value == null || value === '';
}

function parse(template) {
    const root = [];
    let current = root;
    let text = '';
    const flushText = () => {
        if (text) current.push({ type: 'text', value: text });
        text = '';
    };

    for (let i = 0; i < template.length; i++) {
        const ch = template[i];
        if (ch === '\\' && i + 1 < template.length) {
            const next = template[++i];
            text += ESCAPES[next] ?? next;
        } else if (ch === '{') {
            const end = template.indexOf('}', i + 1);
            if (end === -1) {
                text += ch;
                continue;
            }
            flushText();
            current.push({
                type: 'var',
                name: template.slice(i + 1, end).trim(),
            });
            i = end;
        } else if (ch === '[' && current === root) {
            flushText();
            const group = { type: 'group', children: [] };
            root.push(group);
            current = group.children;
        } else if (ch === ']' && current !== root) {
            flushText();
            current = root;
        } else {
            text += ch;
        }
    }
    flushText();
    // 未闭合的 `[`: 当作普通文本处理, 避免整段内容丢失
    if (current !== root) {
        const group = root[root.length - 1];
        root.splice(root.length - 1, 1, { type: 'text', value: '[' });
        root.push(...group.children);
    }
    return root;
}

function renderNodes(nodes, vars) {
    let output = '';
    for (const node of nodes) {
        if (node.type === 'text') {
            output += node.value;
        } else if (node.type === 'var') {
            const value = vars[node.name];
            output += isEmpty(value) ? '' : `${value}`;
        } else if (node.type === 'group') {
            const hasEmpty = node.children.some(
                (child) => child.type === 'var' && isEmpty(vars[child.name]),
            );
            if (!hasEmpty) output += renderNodes(node.children, vars);
        }
    }
    return output;
}

const cache = new Map();

export function renderTemplate(template, vars = {}) {
    const key = `${template ?? ''}`;
    if (!cache.has(key)) cache.set(key, parse(key));
    return renderNodes(cache.get(key), vars);
}

export function formatDate(date, format = 'YYYY-MM-DD') {
    const pad = (n) => `${n}`.padStart(2, '0');
    const tokens = {
        YYYY: `${date.getFullYear()}`,
        MM: pad(date.getMonth() + 1),
        DD: pad(date.getDate()),
        HH: pad(date.getHours()),
        mm: pad(date.getMinutes()),
        ss: pad(date.getSeconds()),
    };
    return format.replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => tokens[token]);
}
