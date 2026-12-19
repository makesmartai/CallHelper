import CoachPage from './pages/CoachPage';
import React from 'react';
import CopilotPage from './pages/CopilotPage';

export default function App() {
  if (window.location.pathname === '/coach') return <CoachPage />;
  return <CopilotPage />;
}
