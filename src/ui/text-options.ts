import type { TextFont } from '../document/items';
import { t } from './i18n';

export const TEXT_SIZES = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 56, 64, 72, 96];

export function textFonts(): [TextFont, string][] {
  return [
    ['sans', t('fontSans')], ['serif', t('fontSerif')], ['hand', t('fontHand')], ['mono', t('fontMono')],
    ['kai', t('fontKai')], ['song', t('fontSong')], ['hei', t('fontHei')], ['rounded', t('fontRounded')],
    ['arial', 'Arial'], ['times', 'Times New Roman'], ['georgia', 'Georgia'], ['verdana', 'Verdana'],
    ['courier', 'Courier New'], ['chalk', 'Chalkboard SE'],
  ];
}
