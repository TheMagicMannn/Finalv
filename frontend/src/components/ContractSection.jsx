import React from 'react';
import { motion } from 'framer-motion';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { smartContractAnalysis } from '../data/analysisData';
import { FileCode, CheckCircle, XCircle, Shield } from 'lucide-react';

export const ContractSection = () => {
  return (
    <section id="contract" className="py-16 sm:py-24 bg-gradient-accent-subtle">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
        >
          <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-2">Smart Contract Analysis</h2>
          <p className="text-base text-muted-foreground mb-8 max-w-2xl">
            Review of the FlashLoanArbitrage.sol Solidity contract that handles on-chain execution.
          </p>
        </motion.div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Contract Info */}
          <Card className="p-6 bg-card border-border lg:col-span-1">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center">
                <FileCode className="w-5 h-5 text-primary" />
              </div>
              <div>
                <h3 className="font-heading text-sm font-semibold text-foreground">{smartContractAnalysis.name}</h3>
                <p className="text-xs text-muted-foreground">Inherits: {smartContractAnalysis.inherits}</p>
              </div>
            </div>

            <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Supported DEX Types</h4>
            <div className="flex flex-wrap gap-1.5 mb-6">
              {smartContractAnalysis.dexTypes.map((dt, i) => (
                <Badge key={i} variant="outline" className="text-xs border-border text-muted-foreground">
                  {dt}
                </Badge>
              ))}
            </div>
          </Card>

          {/* Features */}
          <Card className="p-6 bg-card border-border">
            <h3 className="font-heading text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
              <Shield className="w-4 h-4 text-success" />
              Contract Features
            </h3>
            <ul className="space-y-2.5">
              {smartContractAnalysis.features.map((f, i) => (
                <li key={i} className="flex items-start gap-2 text-sm text-muted-foreground">
                  <CheckCircle className="w-4 h-4 text-success/70 flex-shrink-0 mt-0.5" />
                  {f}
                </li>
              ))}
            </ul>
          </Card>

          {/* Issues */}
          <Card className="p-6 bg-card border-border">
            <h3 className="font-heading text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
              <XCircle className="w-4 h-4 text-destructive" />
              Known Issues
            </h3>
            <ul className="space-y-2.5">
              {smartContractAnalysis.issues.map((issue, i) => (
                <li key={i} className="flex items-start gap-2 text-sm text-muted-foreground">
                  <XCircle className="w-4 h-4 text-destructive/70 flex-shrink-0 mt-0.5" />
                  {issue}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </section>
  );
};
