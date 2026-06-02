import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import * as XLSX from 'xlsx';

const MEDICINE_COLUMNS = [
  'id',
  'name',
  'category',
  'description',
  'quantity',
  'unit',
  'price',
  'expiryDate',
  'manufacturer',
  'batchNumber',
  'minStock',
  'isActive',
  'createdAt',
  'updatedAt'
];

export async function GET() {
  try {
    // 1. Authenticate and check Admin role
    const session = await getSession();
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    // 2. Fetch data from database
    const medicines = await prisma.medicine.findMany();

    // 3. Format data (convert Date objects to ISO strings)
    const formattedMedicines = medicines.map(med => ({
      ...med,
      createdAt: med.createdAt.toISOString(),
      updatedAt: med.updatedAt.toISOString(),
      expiryDate: med.expiryDate ? med.expiryDate.toISOString() : '',
      description: med.description || '',
      manufacturer: med.manufacturer || '',
      batchNumber: med.batchNumber || ''
    }));

    // 4. Create Workbook and Sheets
    const wb = XLSX.utils.book_new();
    const wsMedicines = XLSX.utils.json_to_sheet(formattedMedicines, { header: MEDICINE_COLUMNS });
    XLSX.utils.book_append_sheet(wb, wsMedicines, 'Medicines');

    // 5. Generate Excel file buffer
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    // Format current date-time for the filename: Medicine_Stock_YYYY_MM_DD_HH_MM.xlsx
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const year = now.getFullYear();
    const month = pad(now.getMonth() + 1);
    const day = pad(now.getDate());
    const hour = pad(now.getHours());
    const minute = pad(now.getMinutes());
    const filename = `Medicine_Stock_${year}_${month}_${day}_${hour}_${minute}.xlsx`;

    // 6. Return response
    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`
      }
    });

  } catch (error) {
    console.error('Export Medicine Stock Error:', error);
    return NextResponse.json({ error: 'Internal server error during export' }, { status: 500 });
  }
}
