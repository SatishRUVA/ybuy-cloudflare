import { z } from "zod";

export const EmailSchema = z
  .string()
  .trim()
  .min(1, "Enter your email address.")
  .max(254, "That email address is too long.")
  .pipe(z.email("Enter an email address like name@example.com."));

export const EmailSignInSchema = z.object({ email: EmailSchema });
export type EmailSignInValues = z.infer<typeof EmailSignInSchema>;

export const EmailCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit code from your email."),
});
export type EmailCodeValues = z.infer<typeof EmailCodeSchema>;
