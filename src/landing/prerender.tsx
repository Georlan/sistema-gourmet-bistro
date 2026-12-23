import React from 'react';
import { renderToString } from 'react-dom/server';
import LandingPage from './LandingPage';
import { KOMA_SLOGAN } from '../brand/komaBrand';
import { LANDING_SEO, landingStructuredData, serializeStructuredData } from './seo';

export function render() {
  return {
    html: renderToString(<LandingPage prerendered />),
    seo: LANDING_SEO,
    structuredData: serializeStructuredData(landingStructuredData(KOMA_SLOGAN)),
  };
}
