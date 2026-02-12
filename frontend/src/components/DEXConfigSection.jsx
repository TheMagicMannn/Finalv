import React from 'react';
import { motion } from 'framer-motion';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { dexConfigs } from '../data/analysisData';
import { CheckCircle, AlertTriangle, Zap } from 'lucide-react';

const statusMap = {
  configured: { icon: CheckCircle, color: 'text-success', border: 'border-success/20', bg: 'bg-success/5' },
  partial: { icon: AlertTriangle, color: 'text-warning', border: 'border-warning/20', bg: 'bg-warning/5' },
  warning: { icon: AlertTriangle, color: 'text-warning', border: 'border-warning/20', bg: 'bg-warning/5' },
};

const versionBadge = {
  v4: 'border-accent/30 text-accent bg-accent/5',
  v3: 'border-primary/30 text-primary bg-primary/5',
  v2: 'border-muted-foreground/30 text-muted-foreground bg-muted',
  curve: 'border-warning/30 text-warning bg-warning/5',
};

export const DEXConfigSection = () => {
  return (
    <section id="dex-config" className="py-16 sm:py-24 bg-gradient-accent-subtle">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
        >
          <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-2">DEX Configuration</h2>
          <p className="text-base text-muted-foreground mb-8 max-w-2xl">
            All 11 DEXs configured in the bot with their version, architecture type, and status.
          </p>
        </motion.div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {dexConfigs.map((dex, i) => {
            const config = statusMap[dex.status] || statusMap.configured;
            const StatusIcon = config.icon;
            return (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 12 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.3, delay: i * 0.05 }}
              >
                <Card className={`p-4 sm:p-5 bg-card border-border hover:${config.border} transition-smooth h-full flex flex-col`}>
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <Zap className="w-4 h-4 text-primary/60" />
                      <h3 className="font-heading text-sm font-semibold text-foreground">{dex.name}</h3>
                    </div>
                    <StatusIcon className={`w-4 h-4 ${config.color} flex-shrink-0`} />
                  </div>

                  <div className="space-y-2 flex-1">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className={`text-xs ${versionBadge[dex.version] || versionBadge.v2}`}>
                        {dex.version.toUpperCase()}
                      </Badge>
                      <span className="text-xs text-muted-foreground">{dex.type}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Fee Tiers: <span className="font-mono text-foreground/70">{dex.feeTiers}</span>
                    </p>
                  </div>
                </Card>
              </motion.div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
