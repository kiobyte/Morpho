import { Router } from 'express';
import type { PipelineStep } from '../../shared/types.js';
import { PipelineValidationError, type PipelineEngine } from '../engines/pipelineEngine.js';
import { reasonOf } from '../engines/plainFailure.js';

/** The pipelines somebody has saved. Running one needs the files of the app, see `createApp.ts`. */
export function pipelineRoutes(pipelineEngine: PipelineEngine): Router {
  const router = Router();

  router.get('/api/pipelines', async (_req, res) => {
    try {
      const data = await pipelineEngine.list();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '读取流水线失败') });
    }
  });

  router.post('/api/pipelines', async (req, res) => {
    try {
      const body = req.body as {
        name?: string;
        description?: string;
        steps?: PipelineStep[];
        namingTemplate?: string;
      };
      const pipeline = await pipelineEngine.create({
        name: body.name || '',
        description: body.description,
        steps: body.steps || [],
        namingTemplate: body.namingTemplate,
      });
      res.status(201).json({ pipeline });
    } catch (err) {
      const status = err instanceof PipelineValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '保存流水线失败') });
    }
  });

  router.put('/api/pipelines/:id', async (req, res) => {
    try {
      const body = req.body as Partial<{
        name: string;
        description?: string;
        steps: PipelineStep[];
        namingTemplate?: string;
      }>;
      const pipeline = await pipelineEngine.update(req.params.id, body);
      res.json({ pipeline });
    } catch (err) {
      const status = err instanceof PipelineValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '更新流水线失败') });
    }
  });

  router.delete('/api/pipelines/:id', async (req, res) => {
    try {
      const deleted = await pipelineEngine.delete(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: '流水线不存在' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      const status = err instanceof PipelineValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '删除流水线失败') });
    }
  });

  return router;
}
