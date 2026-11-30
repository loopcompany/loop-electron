'use strict';

const textAttributes = new Set([
  'title', 'label', 'hint', 'placeholder', 'accessibilityLabel', 'accessibilityHint',
  'subTitle', 'subtitle', 'description', 'helperText', 'errorMessage', 'emptyMessage',
  'searchPlaceholder', 'heading', 'caption',
  'buttonLabel', 'cancelLabel', 'confirmLabel', 'message', 'aria-label', 'alt',
]);
const hasPersian = value => /[\u0600-\u06ff]/.test(value);

module.exports = function ({ types: t }) {
  function componentFor(path) {
    return path.findParent(parent => {
      if (!parent.isFunction() || parent.isClassMethod() || parent.isObjectMethod()) return false;
      let outer = parent;
      while (outer.parentPath?.isCallExpression()) {
        const callee = outer.parentPath.node.callee;
        if (!['memo', 'forwardRef'].includes(callee.name || callee.property?.name)) return false;
        outer = outer.parentPath;
      }
      const name = parent.node.id?.name || outer.parentPath?.node.id?.name;
      return /^[A-Z]/.test(name || '') || outer.parentPath?.isExportDefaultDeclaration();
    });
  }

  function translate(path, state, key, values = []) {
    state.file.metadata.loopMessages.add(key);
    const owner = path.isCallExpression() ? null : componentFor(path);
    let translator = t.memberExpression(t.callExpression(t.identifier('require'), [
      t.stringLiteral('i18next'),
    ]), t.identifier('t'));

    if (owner) {
      if (!state.loopOwners.has(owner.node)) {
        const binding = owner.scope.generateUidIdentifier('loopTranslate');
        state.loopOwners.set(owner.node, binding);
        owner.ensureBlock();
        owner.get('body').unshiftContainer('body', t.variableDeclaration('const', [
          t.variableDeclarator(binding, t.memberExpression(
            t.callExpression(t.memberExpression(t.callExpression(t.identifier('require'), [
              t.stringLiteral('react-i18next'),
            ]), t.identifier('useTranslation')), []), t.identifier('t'),
          )),
        ]));
      }
      translator = t.cloneNode(state.loopOwners.get(owner.node));

      // Translated render results memoized with [] must refresh after a language change.
      for (let parent = path.parentPath; parent && parent !== owner; parent = parent.parentPath) {
        if (!parent.isCallExpression()) continue;
        const { callee, arguments: args } = parent.node;
        if (!['useMemo', 'useCallback'].includes(callee.name || callee.property?.name)) continue;
        if (t.isArrayExpression(args[1]) && !args[1].elements.some(item => t.isIdentifier(item, { name: translator.name }))) {
          args[1].elements.push(t.cloneNode(translator));
        }
      }
    }

    const options = [
      t.objectProperty(t.identifier('defaultValue'), t.stringLiteral(key)),
      ...values.map((value, index) => t.objectProperty(t.identifier('value' + index), value)),
    ];
    return t.callExpression(translator, [t.stringLiteral(key), t.objectExpression(options)]);
  }

  function renderedValue(path, state, node) {
    if (t.isStringLiteral(node) && hasPersian(node.value)) return translate(path, state, node.value);
    if (t.isTemplateLiteral(node) && node.quasis.some(part => hasPersian(part.value.cooked ?? part.value.raw))) {
      const key = node.quasis.map((part, index) => {
        const suffix = index < node.expressions.length ? '{{value' + index + '}}' : '';
        return (part.value.cooked ?? part.value.raw) + suffix;
      }).join('');
      return translate(path, state, key, node.expressions);
    }
    if (t.isConditionalExpression(node)) {
      node.consequent = renderedValue(path, state, node.consequent);
      node.alternate = renderedValue(path, state, node.alternate);
    }
    if (t.isLogicalExpression(node)) {
      node.right = renderedValue(path, state, node.right);
    }
    if (t.isArrayExpression(node)) {
      node.elements = node.elements.map(item => renderedValue(path, state, item));
    }
    return node;
  }

  return {
    visitor: {
      Program: {
        enter(path, state) {
          state.loopOwners = new WeakMap();
          state.loopSkip = /[\\/]node_modules[\\/]/.test(state.filename || '');
          state.file.metadata.loopMessages = new Set();
        },
        exit(path, state) {
          state.file.metadata.loopMessages = [...state.file.metadata.loopMessages].sort();
        },
      },
      JSXText(path, state) {
        if (state.loopSkip || !hasPersian(path.node.value)) return;
        const cleaned = t.react.buildChildren({ children: [path.node] })[0]?.value || '';
        const value = cleaned.trim();
        if (!value) return;
        let translated = translate(path, state, value);
        const start = cleaned.slice(0, cleaned.indexOf(value));
        const end = cleaned.slice(cleaned.indexOf(value) + value.length);
        if (start) translated = t.binaryExpression('+', t.stringLiteral(start), translated);
        if (end) translated = t.binaryExpression('+', translated, t.stringLiteral(end));
        path.replaceWith(t.jsxExpressionContainer(translated));
      },
      JSXExpressionContainer(path, state) {
        if (state.loopSkip) return;
        if (path.parentPath.isJSXAttribute() && !textAttributes.has(path.parentPath.node.name.name)) return;
        path.node.expression = renderedValue(path, state, path.node.expression);
      },
      JSXAttribute(path, state) {
        const { name, value } = path.node;
        if (state.loopSkip || !textAttributes.has(name.name) || !t.isStringLiteral(value)) return;
        if (hasPersian(value.value)) {
          path.node.value = t.jsxExpressionContainer(translate(path, state, value.value, []));
        }
      },
      CallExpression(path, state) {
        if (state.loopSkip) return;
        const { callee, arguments: args } = path.node;
        const helper = t.isIdentifier(callee) && ['showToastOrAlert', 'showAlert', 'alert', 'confirm', 'setError'].includes(callee.name);
        const nativeAlert = t.isMemberExpression(callee) && ['Alert', 'window'].includes(callee.object?.name)
          && ['alert', 'confirm', 'prompt'].includes(callee.property?.name);
        if (!helper && !nativeAlert) return;
        for (let index = 0; index < Math.min(2, args.length); index++) {
          args[index] = renderedValue(path, state, args[index]);
        }
        if ((callee.name === 'showAlert' || callee.object?.name === 'Alert') && t.isArrayExpression(args[2])) {
          for (const button of args[2].elements) {
            if (!t.isObjectExpression(button)) continue;
            for (const prop of button.properties) {
              if (t.isObjectProperty(prop) && !prop.computed && (prop.key.name || prop.key.value) === 'text') {
                prop.value = renderedValue(path, state, prop.value);
              }
            }
          }
        }
      },
    },
  };
};
