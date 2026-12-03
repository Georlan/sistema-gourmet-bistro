/**
 * Public marketing entry: avoids importing the 400 KB operational CSS into
 * the pre-rendered landing. Operational hosts still use src/main.tsx.
 */
import React from 'react';
import { hydrateRoot } from 'react-dom/client';
import { initAnalytics } from '../analytics/posthog';
import LandingPage from './LandingPage';
import './public-base.css';

void initAnalytics();

hydrateRoot(
  document.getElementById('root')!,
  <React.StrictMode>
    <LandingPage prerendered />
  </React.StrictMode>,
);
