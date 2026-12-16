import type { TranslationStyleId } from '../types';

export interface TranslationStyleProfile {
  id: TranslationStyleId;
  label: string;
  shortLabel: string;
  description: string;
  promptRule: string;
}

export const TRANSLATION_STYLE_PROFILES: TranslationStyleProfile[] = [
  {
    id: 'litrpg',
    label: 'LitRPG / Sistem',
    shortLabel: 'LitRPG / Sistem',
    description:
      'Oyun arayüzü bildirimlerini, köşeli parantez ([Seviye Atladın], [Durum]) mesajlarını ve yetenek açıklamalarını net, düzenli ve teknik bütünlüğüyle aktarır.',
    promptRule:
      'ÜSLUP PROFİLİ — LİTRPG / SİSTEM: Oyun arayüzü bildirimlerini, köşeli parantez ([...]) mesajlarını, durum (stat) pencerelerini, seviye/puan değerlerini ve yetenek/büyü açıklamalarını net, düzenli ve teknik bütünlüğünü bozmadan Türkçeye aktar.'
  },
  {
    id: 'xianxia',
    label: 'Xianxia / Wuxia',
    shortLabel: 'Xianxia / Wuxia',
    description:
      'Resmi hitapları (Usta, Kıdemli, Tarikat vb.), klan adlarını ve gelişim aşamalarını koruyan akıcı, epik ve edebi Türkçe.',
    promptRule:
      'ÜSLUP PROFİLİ — XIANXIA / WUXIA: Resmi hitapları (Usta, Kıdemli, Tarikat, Genç Efendi, Kıdemli Kardeş vb.), mezhep/klan adlarını ve gelişim (cultivation) aşaması terimlerini özenle koru; epik, akıcı ve edebi bir Türkçe kullan.'
  },
  {
    id: 'dark_fantasy',
    label: 'Karanlık Fantastik',
    shortLabel: 'Karanlık Fantastik',
    description:
      'Gotik, kasvetli ve tekinsiz atmosferi, kadim unvanları ve ağırbaşlı diyalog tonunu güçlü bir edebi Türkçeyle korur.',
    promptRule:
      'ÜSLUP PROFİLİ — KARANLIK FANTASTİK: Karanlık, kasvetli ve gotik atmosferi koru; kadim unvanları, büyü/lanet terminolojisini ve ağırbaşlı diyalog tonunu güçlü ve edebi bir Türkçeyle aktar.'
  },
  {
    id: 'modern',
    label: 'Modern / Akıcı',
    shortLabel: 'Modern / Akıcı',
    description:
      'Karakter diyaloglarını ve anlatımı doğal, akıcı güncel konuşma Türkçesine uyarlar.',
    promptRule:
      'ÜSLUP PROFİLİ — MODERN / AKICI: Karakter diyaloglarını ve anlatımı yapay kalıplardan uzak, doğal, akıcı ve güncel konuşma Türkçesine uyarla.'
  }
];

export const DEFAULT_TRANSLATION_STYLE: TranslationStyleId = 'litrpg';

export function isValidTranslationStyle(value: unknown): value is TranslationStyleId {
  return (
    value === 'litrpg' ||
    value === 'xianxia' ||
    value === 'dark_fantasy' ||
    value === 'modern'
  );
}

export function getTranslationStyleProfile(id?: TranslationStyleId | null): TranslationStyleProfile {
  return (
    TRANSLATION_STYLE_PROFILES.find((p) => p.id === id) ||
    TRANSLATION_STYLE_PROFILES[0]
  );
}
