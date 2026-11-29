# Sarthak Madan — Portfolio

A personal portfolio featuring my projects, open-source contributions, technical skills, and GitHub activity.

[Live site](https://sarthakmadan.vercel.app) · [GitHub](https://github.com/Sarthak-madan334)

## Built with

Next.js, React, TypeScript, Tailwind CSS, Framer Motion, and Lucide React.

## Bloop API rate limiting

The `/api/bloop` endpoint uses Upstash Redis for distributed rate limiting across serverless instances. Configure `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in `.env.local` and in the Vercel project's environment variables. The endpoint allows up to 10 requests per client and 300 requests globally in each rolling 10-minute window. Requests over either limit receive `429 Too Many Requests` with a `Retry-After` header. If Redis is unavailable or not configured, the endpoint fails closed and does not call Groq.

## Highlights

- Responsive light and dark themes
- Project and open-source showcases
- Live GitHub activity and portfolio assistant

## Contact

[LinkedIn](https://www.linkedin.com/in/sarthak-madan-5b002235b/) · [Email](mailto:sarthakmadan88@gmail.com)
