import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { Progress } from './ui/progress';
import { strategies } from '../data/analysisData';
import { ChevronRight, CheckCircle, XCircle, TrendingUp } from 'lucide-react';

const ratingColor = (rating) => {
  if (rating >= 70) return 'text-success';
  if (rating >= 50) return 'text-warning';
  return 'text-destructive';
};

const progressColor = (rating) => {
  if (rating >= 70) return '[&>div]:bg-success';
  if (rating >= 50) return '[&>div]:bg-warning';
  return '[&>div]:bg-destructive';
};

export const StrategySection = () => {
  const [expanded, setExpanded] = useState(null);

  return (
    <section id="strategies" className="py-16 sm:py-24">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
        >
          <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-2">Arbitrage Strategies</h2>
          <p className="text-base text-muted-foreground mb-8 max-w-2xl">
            Deep analysis of the 4 arbitrage strategies including their mathematical formulas,
            logic assessment, and recommendations.
          </p>
        </motion.div>

        <div className="space-y-4">
          {strategies.map((strategy, i) => (
            <motion.div
              key={strategy.id}
              initial={{ opacity: 0, y: 12 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.4, delay: i * 0.1 }}
            >
              <Card
                className={`bg-card border-border overflow-hidden transition-smooth ${
                  expanded === strategy.id ? 'border-primary/25 shadow-glow' : 'hover:border-primary/10'
                }`}
              >
                {/* Header */}
                <button
                  className="w-full p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center gap-4 text-left"
                  onClick={() => setExpanded(expanded === strategy.id ? null : strategy.id)}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-3 mb-2">
                      <TrendingUp className="w-5 h-5 text-primary flex-shrink-0" />
                      <h3 className="font-heading text-lg font-semibold text-foreground">{strategy.name}</h3>
                    </div>
                    <p className="text-sm text-muted-foreground line-clamp-2">{strategy.description}</p>
                  </div>

                  <div className="flex items-center gap-4 flex-shrink-0">
                    <div className="text-right">
                      <div className={`font-heading text-2xl font-bold ${ratingColor(strategy.rating)}`}>
                        {strategy.rating}%
                      </div>
                      <div className="text-xs text-muted-foreground">{strategy.ratingLabel}</div>
                    </div>
                    <div className="w-24 hidden sm:block">
                      <Progress value={strategy.rating} className={`h-2 bg-secondary ${progressColor(strategy.rating)}`} />
                    </div>
                    <ChevronRight
                      className={`w-5 h-5 text-muted-foreground transition-smooth ${
                        expanded === strategy.id ? 'rotate-90' : ''
                      }`}
                    />
                  </div>
                </button>

                {/* Expanded Content */}
                {expanded === strategy.id && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    transition={{ duration: 0.3 }}
                    className="border-t border-border"
                  >
                    <div className="p-4 sm:p-6 space-y-6">
                      {/* Formula */}
                      <div>
                        <h4 className="text-sm font-semibold text-foreground mb-2">Mathematical Formula</h4>
                        <div className="bg-secondary rounded-lg p-4 border border-border">
                          <code className="text-sm font-mono text-accent">{strategy.formula}</code>
                          <p className="text-xs text-muted-foreground mt-2">{strategy.formulaExplain}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        {/* Strengths */}
                        <div>
                          <h4 className="text-sm font-semibold text-success mb-3 flex items-center gap-2">
                            <CheckCircle className="w-4 h-4" /> Strengths
                          </h4>
                          <ul className="space-y-2">
                            {strategy.strengths.map((s, j) => (
                              <li key={j} className="text-sm text-muted-foreground flex items-start gap-2">
                                <span className="w-1.5 h-1.5 rounded-full bg-success mt-2 flex-shrink-0" />
                                {s}
                              </li>
                            ))}
                          </ul>
                        </div>

                        {/* Weaknesses */}
                        <div>
                          <h4 className="text-sm font-semibold text-destructive mb-3 flex items-center gap-2">
                            <XCircle className="w-4 h-4" /> Weaknesses
                          </h4>
                          <ul className="space-y-2">
                            {strategy.weaknesses.map((w, j) => (
                              <li key={j} className="text-sm text-muted-foreground flex items-start gap-2">
                                <span className="w-1.5 h-1.5 rounded-full bg-destructive mt-2 flex-shrink-0" />
                                {w}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 text-xs text-muted-foreground">
                        <Badge variant="outline" className="border-border">
                          Max Hops: {strategy.maxHops}
                        </Badge>
                      </div>
                    </div>
                  </motion.div>
                )}
              </Card>
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  );
};
