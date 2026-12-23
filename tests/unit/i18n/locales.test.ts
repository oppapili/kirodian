import * as de from '@/i18n/locales/de.json';
import * as en from '@/i18n/locales/en.json';
import * as es from '@/i18n/locales/es.json';
import * as fr from '@/i18n/locales/fr.json';
import * as ja from '@/i18n/locales/ja.json';
import * as ko from '@/i18n/locales/ko.json';
import * as pt from '@/i18n/locales/pt.json';
import * as ru from '@/i18n/locales/ru.json';
import * as zhCN from '@/i18n/locales/zh-CN.json';
import * as zhTW from '@/i18n/locales/zh-TW.json';

interface TranslationTree {
  [key: string]: string | TranslationTree;
}

const locales = {
  de,
  es,
  fr,
  ja,
  ko,
  pt,
  ru,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
} as const;

function flattenTranslations(
  translations: TranslationTree,
  prefix = '',
  out: Record<string, string> = {}
): Record<string, string> {
  for (const [key, value] of Object.entries(translations)) {
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') {
      flattenTranslations(value as TranslationTree, nextKey, out);
      continue;
    }

    out[nextKey] = String(value);
  }

  return out;
}

describe('locale files', () => {
  const english = flattenTranslations(en as unknown as TranslationTree);

  it('preserves interpolation parameters in every locale', () => {
    const parameters = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
    for (const translations of Object.values(locales)) {
      const localized = flattenTranslations(translations as unknown as TranslationTree);
      for (const [key, value] of Object.entries(english)) {
        expect({ key, parameters: parameters(localized[key]) }).toEqual({ key, parameters: parameters(value) });
      }
    }
  });

  it('keeps every locale structurally aligned with the English dictionary', () => {
    const englishKeys = Object.keys(english).sort();
    for (const translations of Object.values(locales)) {
      const localeKeys = Object.keys(flattenTranslations(translations as unknown as TranslationTree)).sort();
      expect(localeKeys).toEqual(englishKeys);
    }
  });

  it('does not tell the user to switch to V2 for rewind, which no engine supports', () => {
    const offenders = Object.entries({ en, ...locales }).filter(([, tree]) =>
      /rewind/i.test(flattenTranslations(tree as unknown as TranslationTree)['settings.kiro.acpEngine.desc']));
    expect(offenders.map(([name]) => name)).toEqual([]);
  });

  describe('Claude-derived wording', () => {
    const allLocales = Object.fromEntries(
      Object.entries({ en, ...locales }).map(([name, tree]) => [name, (tree as { default?: unknown }).default ?? tree])
    );
    const retiredPaths = [
      'settings.loadUserSettings',
      'settings.customVariables.desc',
      'settings.enableChrome.desc',
      'settings.cliPath.name',
      'settings.slashCommands.desc',
      'settings.hiddenSlashCommands.desc',
      'settings.claudeSafeMode',
      'settings.tabs.claude',
      'settings.claude',
      'chat.permissionMode.claude',
    ];
    // Model names, quotes and fork-origin mentions would be listed here; none remain today.
    const allowedClaudeKeys: string[] = [];

    function lookup(tree: unknown, path: string): unknown {
      return path.split('.').reduce<unknown>(
        (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
        tree
      );
    }

    it('should not contain retired Claude-only keys in any locale', () => {
      const present = Object.entries(allLocales).flatMap(([name, tree]) =>
        retiredPaths.filter(path => lookup(tree, path) !== undefined).map(path => `${name}:${path}`)
      );
      expect(present).toEqual([]);
    });

    it('should not mention Claude in any locale text outside the allowlist', () => {
      const offenders = Object.entries(allLocales).flatMap(([name, tree]) =>
        Object.entries(flattenTranslations(tree as TranslationTree))
          .filter(([key, value]) => /claude/i.test(value) && !allowedClaudeKeys.includes(key))
          .map(([key]) => `${name}:${key}`)
      );
      expect(offenders).toEqual([]);
    });
  });
});
