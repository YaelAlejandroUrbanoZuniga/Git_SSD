import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { Deps } from '../types/deps';
import * as usersService from '../services/usersService';
import { DEMO_USER } from '../middleware/auth';

const createSchema = z.object({
  email: z.string().min(1),
  role: z.string().min(1),
});

const patchSchema = z
  .object({
    role: z.string().min(1).optional(),
    displayName: z.string().min(1).optional(),
  })
  .refine(data => data.role !== undefined || data.displayName !== undefined, {
    message: 'role or displayName is required',
  });

export function usersController(deps: Deps) {
  const list: RequestHandler = async (_req, res, next) => {
    try {
      res.json(await usersService.listUsers(deps.prisma));
    } catch (err) {
      next(err);
    }
  };

  const create: RequestHandler = async (req, res, next) => {
    try {
      const input = createSchema.parse(req.body);
      const actor = req.user ?? DEMO_USER;
      res.status(201).json(await usersService.createUser(deps.prisma, actor, input));
    } catch (err) {
      next(err);
    }
  };

  const updateRole: RequestHandler = async (req, res, next) => {
    try {
      const input = patchSchema.parse(req.body);
      const actor = req.user ?? DEMO_USER;
      res.json(await usersService.updateUser(deps.prisma, deps.env, actor, req.params.id, input));
    } catch (err) {
      next(err);
    }
  };

  const remove: RequestHandler = async (req, res, next) => {
    try {
      const actor = req.user ?? DEMO_USER;
      await usersService.deleteUser(deps.prisma, deps.env, actor, req.params.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  return { list, create, updateRole, remove };
}
