import { renderToStaticMarkup } from 'react-dom/server';
import SetupLayout from './layout';
import { SetupNextSteps, SetupRecommendations } from './done/SetupNextSteps';
import { NewsletterPreferencePanel } from '../signup/complete/NewsletterPreferencePanel';

export function renderSetupForSim(): string {
  return renderToStaticMarkup(<SetupLayout>{null}</SetupLayout>);
}

export function renderRecommendationsForSim(): string {
  return renderToStaticMarkup(<SetupRecommendations />);
}

export function renderNextStepsForSim(): string {
  return renderToStaticMarkup(<SetupNextSteps />);
}

export function renderNewsletterForSim(): string {
  return renderToStaticMarkup(<NewsletterPreferencePanel />);
}
