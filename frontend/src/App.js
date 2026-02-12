import React from 'react';
import { NavigationHeader } from './components/NavigationHeader';
import { HeroSection } from './components/HeroSection';
import { ArchitectureSection } from './components/ArchitectureSection';
import { StrategySection } from './components/StrategySection';
import { DEXConfigSection } from './components/DEXConfigSection';
import { AnalysisSection } from './components/AnalysisSection';
import { ContractSection } from './components/ContractSection';
import { TodoSection } from './components/TodoSection';
import { FooterSection } from './components/FooterSection';

function App() {
  return (
    <div className="min-h-screen bg-background">
      <NavigationHeader />
      <main>
        <HeroSection />
        <ArchitectureSection />
        <StrategySection />
        <DEXConfigSection />
        <AnalysisSection />
        <ContractSection />
        <TodoSection />
      </main>
      <FooterSection />
    </div>
  );
}

export default App;
