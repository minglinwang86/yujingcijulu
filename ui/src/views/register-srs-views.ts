/** Register the review and notebook views; settings are opened by the shell (`context.openSettings`). */
import '../styles/views-srs.css';
import type { ViewRenderer } from '../main';
import type { View } from '../state/store';
import { renderNotebooksView } from './notebooks-view';
import { renderReviewView } from './review-view';

export function registerSrsViews(registerView: (view: View, renderer: ViewRenderer) => void): void {
  registerView('review', renderReviewView);
  registerView('notebooks', renderNotebooksView);
}
