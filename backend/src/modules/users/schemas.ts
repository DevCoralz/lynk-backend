import { z } from 'zod';
import {
  dateOfBirthSchema,
  profilePicSchema,
  usernameSchema,
} from '../../shared/lib/username.js';

export const idSchema = z.string().uuid('Not a valid user id');

export const updateMeSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    bio: z.string().trim().max(500).nullable().optional(),
    profilePic: profilePicSchema.nullable().optional(),
    dateOfBirth: dateOfBirthSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export const setupSchema = z.object({
  username: usernameSchema,
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  dateOfBirth: dateOfBirthSchema,
  bio: z.string().trim().max(500).nullable().optional(),
  profilePic: profilePicSchema.nullable().optional(),
});

export const usernameBodySchema = z.object({ username: usernameSchema });

export const searchUsersQuerySchema = z.object({
  q: z.string().trim().min(3, 'Search needs at least 3 characters').max(50),
});

export const usernameParamSchema = z.object({
  username: z.string().trim().toLowerCase().min(3).max(30),
});

export const userIdParamSchema = z.object({ id: idSchema });