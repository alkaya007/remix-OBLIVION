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
    id: 'xianxia',
    label: 'Xianxia / Fantastik (Wuxia)',
    shortLabel: 'Xianxia / Fantastik',
    description:
      'Resmi hitapları (Usta, Kıdemli, Tarikat vb.), klan adlarını ve gelişim aşamalarını koruyan akıcı, epik ve edebi Türkçe.',
    promptRule:
      'ÜSLUP PROFİLİ — XIANXIA / FANTASTİK: Resmi hitapları (Usta, Kıdemli, Tarikat, Genç Efendi, Kıdemli Kardeş vb.), mezhep/klan adlarını ve gelişim (cultivation) aşaması terimlerini özenle koru; epik, akıcı ve edebi bir Türkçe kullan.'
  },
  {
    id: 'litrpg',
    label: 'LitRPG / Sistem',
    shortLabel: 'LitRPG / Sistem',
    description:
      'Oyun arayüzü bildirimlerini, durum (stat) pencerelerini ve yetenek açıklamalarını net, düzenli ve teknik bütünlüğüyle aktarır.',
    promptRule:
      'ÜSLUP PROFİLİ — LİTRPG / SİSTEM: Oyun arayüzü bildirimlerini, köşeli parantez ([...]) mesajlarını, durum (stat) pencerelerini, seviye/puan değerlerini ve yetenek/büyü açıklamalarını net, düzenli ve teknik bütünlüğünü bozmadan Türkçeye aktar.'
  },
  {
    id: 'modern',
    label: 'Modern / Günlük',
    shortLabel: 'Modern / Günlük',
    description:
      'Karakter diyaloglarını ve anlatımı doğal, akıcı güncel konuşma Türkçesine uyarlar.',
    promptRule:
      'ÜSLUP PROFİLİ — MODERN / GÜNLÜK: Karakter diyaloglarını ve anlatımı yapay kalıplardan uzak, doğal, akıcı ve güncel konuşma Türkçesine uyarla.'
  }
];

export const DEFAULT_TRANSLATION_STYLE: TranslationStyleId = 'xianxia';

export function isValidTranslationStyle(value: unknown): value is TranslationStyleId {
  return value === 'xianxia' || value === 'litrpg' || value === 'modern';
}

export function getTranslationStyleProfile(id?: TranslationStyleId | null): TranslationStyleProfile {
  return (
    TRANSLATION_STYLE_PROFILES.find((p) => p.id === id) ||
    TRANSLATION_STYLE_PROFILES[0]
  );
}
