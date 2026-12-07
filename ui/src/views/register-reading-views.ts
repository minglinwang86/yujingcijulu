/** Reading and reference view registration for the workbench shell. */
import '../styles/views-reading.css';
import type { ViewRenderer } from '../main';
import type { View } from '../state/store';
import { renderCoursesView } from './courses-view';
import { renderDictView } from './dict-view';
import { renderGrammarView } from './grammar-view';
import { renderStudyView } from './study-view';

export function registerReadingViews(registerView: (view: View, renderer: ViewRenderer) => void): void {
  registerView('courses', renderCoursesView);
  registerView('study', renderStudyView);
  registerView('grammar', renderGrammarView);
  registerView('dict', renderDictView);
}
