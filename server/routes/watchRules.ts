import { Router } from 'express';
import { reasonOf } from '../engines/plainFailure.js';
import { WatchRuleValidationError, type CreateWatchRuleInput, type WatchFolderManager } from '../engines/watchFolderEngine.js';
import type { LiveEvents } from '../liveEvents.js';

/** The rules of the watched folders. */
export function watchRoutes(watchManager: WatchFolderManager, live: LiveEvents): Router {
  const router = Router();

  router.get('/api/watch/rules', async (_req, res) => {
    try {
      const data = await watchManager.list();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '读取监控规则失败') });
    }
  });

  router.post('/api/watch/rules', async (req, res) => {
    try {
      const rule = await watchManager.create(req.body as CreateWatchRuleInput);
      res.status(201).json({ rule });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '创建监控规则失败') });
    }
  });

  router.put('/api/watch/rules/:id', async (req, res) => {
    try {
      const rule = await watchManager.update(req.params.id, req.body as Partial<CreateWatchRuleInput>);
      res.json({ rule });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '更新监控规则失败') });
    }
  });

  router.delete('/api/watch/rules/:id', async (req, res) => {
    try {
      const deleted = await watchManager.delete(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: '监控规则不存在' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '删除监控规则失败') });
    }
  });

  router.post('/api/watch/rules/:id/scan', live.job<{ id: string }>(), async (req, res) => {
    try {
      const events = await watchManager.scanRuleNow(req.params.id);
      res.json({ events });
    } catch (err) {
      const status = err instanceof WatchRuleValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '手动扫描监控目录失败') });
    }
  });

  return router;
}
