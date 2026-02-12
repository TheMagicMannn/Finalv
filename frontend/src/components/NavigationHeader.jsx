import React, { useState, useEffect } from 'react';
import { Button } from './ui/button';
import { GitBranch, Menu, X } from 'lucide-react';

const navItems = [
  { label: 'Overview', href: '#overview' },
  { label: 'Architecture', href: '#architecture' },
  { label: 'Strategies', href: '#strategies' },
  { label: 'DEX Config', href: '#dex-config' },
  { label: 'Analysis', href: '#analysis' },
  { label: 'Contract', href: '#contract' },
  { label: 'TODO', href: '#todo' },
];

export const NavigationHeader = () => {
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-50 transition-smooth ${
        scrolled ? 'glass-panel shadow-md' : 'bg-transparent'
      }`}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center">
              <GitBranch className="w-4 h-4 text-primary" />
            </div>
            <span className="font-heading font-semibold text-foreground text-sm sm:text-base">SupergayV2 Analysis</span>
          </div>

          <nav className="hidden lg:flex items-center gap-1">
            {navItems.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground transition-smooth rounded-md hover:bg-secondary"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-3">
            <a
              href="https://github.com/kylescloud/Supergay/tree/SupergayV2"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Button variant="outline" size="sm" className="hidden sm:flex gap-2 text-muted-foreground hover:text-foreground border-border hover:border-primary/30">
                <GitBranch className="w-3.5 h-3.5" />
                View Repo
              </Button>
            </a>
            <button
              className="lg:hidden p-2 rounded-md hover:bg-secondary text-muted-foreground"
              onClick={() => setMobileOpen(!mobileOpen)}
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {mobileOpen && (
        <div className="lg:hidden glass-panel border-t border-border">
          <div className="px-4 py-3 space-y-1">
            {navItems.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="block px-3 py-2 text-sm text-muted-foreground hover:text-foreground transition-smooth rounded-md hover:bg-secondary"
                onClick={() => setMobileOpen(false)}
              >
                {item.label}
              </a>
            ))}
          </div>
        </div>
      )}
    </header>
  );
};
