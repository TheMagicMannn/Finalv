import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs';
import { fileAnalysis } from '../data/analysisData';
import { CheckCircle, XCircle, AlertTriangle, FileText, FolderOpen, Trash2 } from 'lucide-react';

const statusConfig = {
  configured: { icon: CheckCircle, color: 'text-success', bg: 'bg-success/10', label: 'Active' },
  unused: { icon: XCircle, color: 'text-destructive', bg: 'bg-destructive/10', label: 'Unused' },
  partial: { icon: AlertTriangle, color: 'text-warning', bg: 'bg-warning/10', label: 'Partial' },
};

export const ArchitectureSection = () => {
  return (
    <section id="architecture" className="py-16 sm:py-24">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
        >
          <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground mb-2">File Architecture</h2>
          <p className="text-base text-muted-foreground mb-8 max-w-2xl">
            Analysis of what's configured and actively used vs. backup/unused files in the repository.
          </p>
        </motion.div>

        <Tabs defaultValue="active" className="w-full">
          <TabsList className="bg-secondary border border-border mb-6">
            <TabsTrigger value="active" className="data-[state=active]:bg-primary/10 data-[state=active]:text-primary flex items-center gap-2">
              <CheckCircle className="w-3.5 h-3.5" />
              Active ({fileAnalysis.activeFiles.length})
            </TabsTrigger>
            <TabsTrigger value="unused" className="data-[state=active]:bg-destructive/10 data-[state=active]:text-destructive flex items-center gap-2">
              <Trash2 className="w-3.5 h-3.5" />
              Unused ({fileAnalysis.unusedFiles.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="active">
            <div className="space-y-2">
              {fileAnalysis.activeFiles.map((file, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, x: -8 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.3, delay: i * 0.02 }}
                >
                  <Card className="p-3 sm:p-4 bg-card border-border hover:border-primary/15 transition-smooth">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <FileText className="w-4 h-4 text-primary/60 flex-shrink-0" />
                        <code className="text-xs sm:text-sm font-mono text-accent truncate">{file.path}</code>
                      </div>
                      <p className="text-xs sm:text-sm text-muted-foreground flex-1 pl-6 sm:pl-0">{file.purpose}</p>
                      <Badge variant="outline" className="border-success/30 text-success bg-success/5 text-xs self-start sm:self-center flex-shrink-0">
                        Active
                      </Badge>
                    </div>
                  </Card>
                </motion.div>
              ))}
            </div>
          </TabsContent>

          <TabsContent value="unused">
            <div className="space-y-2">
              {fileAnalysis.unusedFiles.map((file, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, x: -8 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.3, delay: i * 0.02 }}
                >
                  <Card className="p-3 sm:p-4 bg-card border-border hover:border-destructive/15 transition-smooth">
                    <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <Trash2 className="w-4 h-4 text-destructive/60 flex-shrink-0" />
                        <code className="text-xs sm:text-sm font-mono text-muted-foreground truncate">{file.path}</code>
                      </div>
                      <div className="flex-1 pl-6 sm:pl-0">
                        <p className="text-xs sm:text-sm text-muted-foreground">{file.purpose}</p>
                        <p className="text-xs text-destructive/80 mt-1">Reason: {file.reason}</p>
                      </div>
                      <Badge variant="outline" className="border-destructive/30 text-destructive bg-destructive/5 text-xs self-start flex-shrink-0">
                        Unused
                      </Badge>
                    </div>
                  </Card>
                </motion.div>
              ))}
            </div>
          </TabsContent>
        </Tabs>
      </div>
    </section>
  );
};
