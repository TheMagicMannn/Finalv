import React from 'react';
import { motion } from 'framer-motion';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { strengths, weaknesses } from '../data/analysisData';
import { CheckCircle, XCircle, AlertTriangle, ShieldAlert } from 'lucide-react';

const severityConfig = {
  critical: { color: 'text-destructive', bg: 'bg-destructive/10', border: 'border-destructive/20', label: 'Critical' },
  high: { color: 'text-warning', bg: 'bg-warning/10', border: 'border-warning/20', label: 'High' },
  medium: { color: 'text-accent', bg: 'bg-accent/10', border: 'border-accent/20', label: 'Medium' },
  resolved: { color: 'text-success', bg: 'bg-success/10', border: 'border-success/20', label: 'Resolved' },
};

export const AnalysisSection = () => {
  return (
    <section id="analysis" className="py-16 sm:py-24">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
        >
          <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-2">Strengths & Weaknesses</h2>
          <p className="text-base text-muted-foreground mb-8 max-w-2xl">
            A balanced assessment of what the bot does well and what needs improvement.
          </p>
        </motion.div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Strengths */}
          <div>
            <div className="flex items-center gap-2 mb-4">
              <CheckCircle className="w-5 h-5 text-success" />
              <h3 className="font-heading text-lg font-semibold text-success">Strengths ({strengths.length})</h3>
            </div>
            <div className="space-y-3">
              {strengths.map((item, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, x: -8 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.3, delay: i * 0.04 }}
                >
                  <Card className="p-4 bg-card border-border hover:border-success/15 transition-smooth">
                    <h4 className="text-sm font-semibold text-foreground mb-1">{item.title}</h4>
                    <p className="text-xs text-muted-foreground">{item.description}</p>
                  </Card>
                </motion.div>
              ))}
            </div>
          </div>

          {/* Weaknesses */}
          <div>
            <div className="flex items-center gap-2 mb-4">
              <ShieldAlert className="w-5 h-5 text-destructive" />
              <h3 className="font-heading text-lg font-semibold text-destructive">Weaknesses ({weaknesses.length})</h3>
            </div>
            <div className="space-y-3">
              {weaknesses.map((item, i) => {
                const sev = severityConfig[item.severity] || severityConfig.medium;
                return (
                  <motion.div
                    key={i}
                    initial={{ opacity: 0, x: 8 }}
                    whileInView={{ opacity: 1, x: 0 }}
                    viewport={{ once: true }}
                    transition={{ duration: 0.3, delay: i * 0.04 }}
                  >
                    <Card className={`p-4 bg-card border-border hover:${sev.border} transition-smooth`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold text-foreground mb-1">{item.title}</h4>
                          <p className="text-xs text-muted-foreground">{item.description}</p>
                        </div>
                        <Badge variant="outline" className={`${sev.border} ${sev.color} ${sev.bg} text-xs flex-shrink-0`}>
                          {sev.label}
                        </Badge>
                      </div>
                    </Card>
                  </motion.div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
