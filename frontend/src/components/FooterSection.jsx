import React from 'react';
import { GitBranch, ExternalLink } from 'lucide-react';

export const FooterSection = () => {
  return (
    <footer className="py-12 border-t border-border">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center">
              <GitBranch className="w-4 h-4 text-primary" />
            </div>
            <div>
              <p className="text-sm font-heading font-semibold text-foreground">SupergayV2 Bot Analysis</p>
              <p className="text-xs text-muted-foreground">Base Chain Aave V3 Flash Loan Arbitrage</p>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <a
              href="https://github.com/kylescloud/Supergay/tree/SupergayV2"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 hover:text-foreground transition-smooth"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              GitHub Repository
            </a>
            <span className="text-border">|</span>
            <span>Analysis Report</span>
          </div>
        </div>
      </div>
    </footer>
  );
};
