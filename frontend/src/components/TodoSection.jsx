import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { Checkbox } from './ui/checkbox';
import { todoList } from '../data/analysisData';
import { ListChecks, ChevronDown, ChevronUp } from 'lucide-react';

const priorityConfig = {
  critical: { color: 'text-destructive', bg: 'bg-destructive/10', border: 'border-destructive/20' },
  high: { color: 'text-warning', bg: 'bg-warning/10', border: 'border-warning/20' },
  medium: { color: 'text-accent', bg: 'bg-accent/10', border: 'border-accent/20' },
};

export const TodoSection = () => {
  // PHASE 1 tasks are pre-checked since they are now complete
  const [checked, setChecked] = useState(() => {
    const initial = {};
    todoList.forEach((phase, phaseIdx) => {
      phase.items.forEach((item, itemIdx) => {
        if (item.done) {
          initial[`${phaseIdx}-${itemIdx}`] = true;
        }
      });
    });
    return initial;
  });
  const [expandedPhase, setExpandedPhase] = useState('Phase 1: Critical Fixes');

  const toggleCheck = (phaseIdx, itemIdx) => {
    const key = `${phaseIdx}-${itemIdx}`;
    setChecked(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const totalItems = todoList.reduce((sum, phase) => sum + phase.items.length, 0);
  const completedItems = Object.values(checked).filter(Boolean).length;

  return (
    <section id="todo" className="py-16 sm:py-24">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
        >
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground">Step-by-Step TODO</h2>
            <Badge variant="outline" className="border-primary/30 text-primary bg-primary/5">
              {completedItems}/{totalItems} checked
            </Badge>
          </div>
          <p className="text-base text-muted-foreground mb-8 max-w-2xl">
            Prioritized action plan to transform this into a profitable production arbitrage bot.
          </p>
        </motion.div>

        <div className="space-y-4">
          {todoList.map((phase, phaseIdx) => {
            const config = priorityConfig[phase.priority] || priorityConfig.medium;
            const isExpanded = expandedPhase === phase.phase;
            const phaseCompleted = phase.items.filter((_, itemIdx) => checked[`${phaseIdx}-${itemIdx}`]).length;

            return (
              <motion.div
                key={phaseIdx}
                initial={{ opacity: 0, y: 12 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.3, delay: phaseIdx * 0.08 }}
              >
                <Card className={`bg-card border-border overflow-hidden transition-smooth ${isExpanded ? 'shadow-glow border-primary/15' : ''}`}>
                  <button
                    className="w-full p-4 sm:p-5 flex items-center gap-4 text-left"
                    onClick={() => setExpandedPhase(isExpanded ? null : phase.phase)}
                  >
                    <ListChecks className={`w-5 h-5 ${config.color} flex-shrink-0`} />
                    <div className="flex-1 min-w-0">
                      <h3 className="font-heading text-sm sm:text-base font-semibold text-foreground">{phase.phase}</h3>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {phaseCompleted}/{phase.items.length} tasks checked
                      </p>
                    </div>
                    <Badge variant="outline" className={`${config.border} ${config.color} ${config.bg} text-xs`}>
                      {phase.priority}
                    </Badge>
                    {isExpanded ? (
                      <ChevronUp className="w-4 h-4 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-muted-foreground" />
                    )}
                  </button>

                  {isExpanded && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      transition={{ duration: 0.3 }}
                      className="border-t border-border"
                    >
                      <div className="p-4 sm:p-5 space-y-3">
                        {phase.items.map((item, itemIdx) => {
                          const key = `${phaseIdx}-${itemIdx}`;
                          const isChecked = checked[key] || false;
                          return (
                            <div
                              key={itemIdx}
                              className={`flex items-start gap-3 p-3 rounded-lg transition-smooth ${
                                isChecked ? 'bg-success/5 border border-success/10' : 'bg-secondary/50 border border-transparent hover:border-border'
                              }`}
                            >
                              <Checkbox
                                checked={isChecked}
                                onCheckedChange={() => toggleCheck(phaseIdx, itemIdx)}
                                className="mt-0.5 border-muted-foreground/40 data-[state=checked]:bg-primary data-[state=checked]:border-primary"
                              />
                              <span
                                className={`text-sm ${
                                  isChecked ? 'text-muted-foreground line-through' : 'text-foreground'
                                }`}
                              >
                                {item.task}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </motion.div>
                  )}
                </Card>
              </motion.div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
