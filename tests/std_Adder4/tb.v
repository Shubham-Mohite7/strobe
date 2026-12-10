module tb;
  reg [3:0] a, b;
  reg cin;
  wire [3:0] s;
  wire cout;
  integer i, errors;

  std_Adder4 dut (
    .A0(a[0]), .A1(a[1]), .A2(a[2]), .A3(a[3]),
    .B0(b[0]), .B1(b[1]), .B2(b[2]), .B3(b[3]),
    .Cin(cin),
    .S0(s[0]), .S1(s[1]), .S2(s[2]), .S3(s[3]),
    .Cout(cout)
  );

  initial begin
    errors = 0;
    for (i = 0; i < 512; i = i + 1) begin
      {cin, a, b} = i[8:0];
      #1;
      if ({cout, s} !== a + b + cin) begin
        errors = errors + 1;
        $display("FAIL: %0d + %0d + %0d = %0d (got %b%b)", a, b, cin, a + b + cin, cout, s);
      end
    end
    if (errors == 0) $display("PASS: all 512 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule