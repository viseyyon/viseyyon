// CRM Form Submission Handler
// Saves to database AND sends Telegram notification

import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';

export default async function handler(req, res) {
  // The form is served from the company domains but this function lives on Vercel, so browsers send a
  // preflight (OPTIONS) first. Without an answer to it the browser never sends the lead at all.
  const ALLOWED = ['https://www.viseyyon.com', 'https://viseyyon.com', 'https://www.viseyyon.in', 'https://viseyyon.in', 'https://www.viseyyon.tech', 'https://viseyyon.tech', 'https://viseyyon-website2.vercel.app'];
  const origin = req.headers.origin;
  if (ALLOWED.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();

  // Only allow POST requests
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const formData = req.body;

    // Validate required fields
    if (!formData.firstName || !formData.lastName || !formData.email || !formData.message) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields'
      });
    }

    // Initialize Supabase client
    const supabase = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_KEY
    );

    // Save to database
    const { data: lead, error: dbError } = await supabase
      .from('leads')
      .insert([
        {
          first_name: formData.firstName,
          last_name: formData.lastName,
          email: formData.email,
          company: formData.company || null,
          company_size: formData.companySize || null,
          interest: formData.interest || null,
          message: formData.message,
          status: 'new',
          source: 'contact_form'
        }
      ])
      .select()
      .single();

    if (dbError) {
      console.error('Database error:', dbError);
      // Continue to send Telegram even if DB fails
    }

    // Send Telegram notification and the email copy to the company mailbox (the durable record)
    const [telegramSent, emailSent] = await Promise.all([sendTelegramNotification(formData, lead?.id), sendLeadEmail(formData)]);

    // Only tell the visitor it worked if the lead actually reached somewhere it will be read.
    if (!lead?.id && !telegramSent && !emailSent) {
      return res.status(502).json({ success: false, error: 'Could not deliver your message' });
    }

    return res.status(200).json({
      success: true,
      emailSent,
      message: "Thank you! Your message has been sent. We'll get back to you within 24 hours.",
      leadId: lead?.id,
      telegramSent
    });

  } catch (error) {
    console.error('Error:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
}

// Email the lead to the company mailbox. The subject carries the visitor's address so the mailbox
// assistant can tell whom to answer; Reply-To makes a manual reply go to the visitor too.
async function sendLeadEmail(formData) {
  const user = process.env.LEAD_SMTP_USER, pass = process.env.LEAD_SMTP_PASS;
  if (!user || !pass) {
    console.warn('Lead email not configured');
    return false;
  }
  const clean = v => String(v || '').replace(/[\r\n<>]/g, ' ').trim().slice(0, 120);
  const name = clean(`${formData.firstName} ${formData.lastName}`), email = clean(formData.email);
  try {
    const transport = nodemailer.createTransport({ host: process.env.LEAD_SMTP_HOST || 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
    await transport.sendMail({
      from: `"Viseyyon website" <${user}>`,
      to: process.env.LEAD_TO || user,
      replyTo: email,
      subject: `Website enquiry from ${name} <${email}>`,
      text: `${String(formData.message || '').slice(0, 4000)}\n\n---\nName: ${name}\nEmail: ${email}\nCompany: ${clean(formData.company) || 'Not provided'}\nSize: ${clean(formData.companySize) || 'Not provided'}\nInterest: ${clean(formData.interest) || 'Not specified'}\nSent from the website contact form.`,
    });
    return true;
  } catch (error) {
    console.error('Lead email error:', error);
    return false;
  }
}

async function sendTelegramNotification(formData, leadId) {
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.warn('Telegram not configured');
    return false;
  }

  const message = `
🔔 *New Lead Submission* ${leadId ? `#${leadId.substring(0, 8)}` : ''}

👤 *Name:* ${formData.firstName} ${formData.lastName}
📧 *Email:* ${formData.email}
🏢 *Company:* ${formData.company || 'Not provided'}
📊 *Size:* ${formData.companySize || 'Not provided'}
🎯 *Interest:* ${formData.interest || 'Not specified'}

💬 *Message:*
${formData.message}

---
⏰ ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
${leadId ? `\n🔗 Lead ID: ${leadId}` : ''}
  `.trim();

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID,
          text: message,
          parse_mode: 'Markdown',
        }),
      }
    );

    const result = await response.json();
    return result.ok;
  } catch (error) {
    console.error('Telegram error:', error);
    return false;
  }
}
