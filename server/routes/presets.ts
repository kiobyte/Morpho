import { Router } from 'express';
import { reasonOf } from '../engines/plainFailure.js';
import { PresetValidationError, type CreatePresetInput, type PresetStore } from '../engines/presetStore.js';

/** The presets somebody has saved, for the main window and the quick wheel alike. */
export function presetRoutes(presetStore: PresetStore): Router {
  const router = Router();

  router.get('/api/presets', async (_req, res) => {
    try {
      const presets = await presetStore.list();
      res.json({ presets });
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '读取自定义预设失败') });
    }
  });

  router.post('/api/presets', async (req, res) => {
    try {
      const preset = await presetStore.create(req.body as CreatePresetInput);
      res.status(201).json({ preset });
    } catch (err) {
      const status = err instanceof PresetValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '创建预设失败') });
    }
  });

  router.put('/api/presets/:id', async (req, res) => {
    try {
      const preset = await presetStore.update(req.params.id, req.body as Partial<CreatePresetInput>);
      res.json({ preset });
    } catch (err) {
      const status = err instanceof PresetValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '更新预设失败') });
    }
  });

  router.delete('/api/presets/:id', async (req, res) => {
    try {
      const deleted = await presetStore.delete(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: '预设不存在' });
        return;
      }
      res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      const status = err instanceof PresetValidationError ? err.statusCode : 500;
      res.status(status).json({ error: reasonOf(err, '删除预设失败') });
    }
  });

  router.post('/api/presets/import', async (req, res) => {
    try {
      const body = req.body as { presets?: unknown[] };
      if (!Array.isArray(body?.presets)) {
        res.status(400).json({ error: '缺少 presets 数组' });
        return;
      }
      const result = await presetStore.importMany(body.presets);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: reasonOf(err, '导入预设失败') });
    }
  });

  return router;
}
