import { Router } from 'express';
import { config } from '../config';
import { ModelCatalog } from '../lib/modelCatalog';

export const modelCatalog = new ModelCatalog(() => ({
  openai: config.openAiApiKey,
  anthropic: config.anthropicApiKey,
  xai: config.xaiApiKey,
}));

const router = Router();

router.get('/', async (req, res) => {
  const force = req.query.refresh === '1';
  try {
    res.json(await modelCatalog.get(force));
  } catch {
    res.status(500).json({ error: 'Could not build the model list.' });
  }
});

export default router;
