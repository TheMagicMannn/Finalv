import React from 'react';
import { motion } from 'framer-motion';
import { Badge } from './ui/badge';
import { Card } from './ui/card';
import { botOverview, keyMetrics } from '../data/analysisData';
import { Layers, Brain, Database, Coins, Server, FileCode } from 'lucide-react';

const iconMap = {
  layers: Layers,
  brain: Brain,
  database: Database,
  coins: Coins,
  server: Server,
  'file-code': FileCode,
};

export const HeroSection = () => {
  return (
    <section id="overview" className="relative pt-24 pb-16 sm:pt-32 sm:pb-24">
      {/* Subtle glow */}
      <div className="absolute inset-0 bg-gradient-glow pointer-events-none" />

      <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
          className="max-w-3xl"
        >
          <div className="flex items-center gap-3 mb-6">
            <Badge variant="outline" className="border-primary/30 text-primary bg-primary/5 font-mono text-xs">
              Base Chain
            </Badge>
            <Badge variant="outline" className="border-warning/30 text-warning bg-warning/5 font-mono text-xs">
              {botOverview.status}
            </Badge>
          </div>

          <h1 className="font-heading text-4xl sm:text-5xl lg:text-6xl font-bold leading-tight mb-4">
            <span className="text-foreground">Flash Loan </span>
            <span className="text-gradient-primary">Arbitrage Bot</span>
            <span className="text-foreground"> Analysis</span>
          </h1>

          <p className="text-base sm:text-lg text-muted-foreground leading-relaxed max-w-2xl mb-4">
            Comprehensive code review of the SupergayV2 Aave V3 flash loan arbitrage bot targeting
            11 DEXs on Base chain. This report covers configuration status, strategy logic, math
            formulas, strengths, weaknesses, and a prioritized action plan.
          </p>

          <div className="flex flex-wrap gap-3 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-primary" />
              {botOverview.language}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-accent" />
              {botOverview.flashLoanProvider}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-warning" />
              {botOverview.chain}
            </span>
          </div>
        </motion.div>

        {/* Key Metrics Grid */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.2 }}
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mt-12"
        >
          {keyMetrics.map((metric, i) => {
            const Icon = iconMap[metric.icon];
            return (
              <Card
                key={i}
                className="p-4 bg-card border-border hover:border-primary/20 transition-smooth group"
              >
                <div className="flex items-center gap-2 mb-2">
                  {Icon && <Icon className="w-4 h-4 text-primary/70 group-hover:text-primary transition-smooth" />}
                  <span className="text-xs text-muted-foreground">{metric.label}</span>
                </div>
                <div className="font-heading text-2xl font-bold text-foreground">{metric.value}</div>
                <div className="text-xs text-muted-foreground mt-0.5">{metric.detail}</div>
              </Card>
            );
          })}
        </motion.div>
      </div>
    </section>
  );
};
